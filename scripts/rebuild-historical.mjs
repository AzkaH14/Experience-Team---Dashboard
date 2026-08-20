/**
 * Freeze the HubSpot historical export (Google Sheet) into src/data/historical-tickets.json.
 * Run once (and re-run only if the sheet's contents genuinely change):
 *   npx tsx scripts/rebuild-historical.mjs
 *
 * Source: odoo_instruct.md §4. Applies the resolved policy decisions from §10:
 *   - Ticket status = Cancelled  -> dropped entirely (381 rows)
 *   - Ticket Category = QA Complaints -> dropped entirely (40 rows)
 *   - Ticket Category = Engagement Visit -> folded into "Engagement Call" (6 rows)
 *   - Claimable Engagement Hours -> not mapped, column dropped
 * Boundary: only rows with Create date (Asia/Karachi) < CUTOVER_DATE are kept —
 * the sheet supplies history strictly before the cutover; Odoo supplies the rest.
 */
import { writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHEET_ID =
  process.env.HISTORICAL_SHEET_ID || "1wTr5c5dc0iWIhgrTfBg5ZPWXYdopwcEyWD2oSkC9yq4";
const SHEET_GID = process.env.HISTORICAL_SHEET_GID || "43693950";
const CSV_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${SHEET_GID}`;

const { CUTOVER_UTC_MS, CUTOVER_DATE } = await import("../src/lib/cutover.ts");
const { formatDisplayDate, formatMonth } = await import("../src/lib/date-format.ts");
const { stripEmptyHubSpotFormFields } = await import("../src/lib/hubspot-description.ts");
const { formatHubSpotBenefactorLabel } = await import(
  "../src/lib/client-registry/name-match.ts"
);

/** RFC4180-ish CSV parser — mirrors integrations/google-sheets.ts#parseCsv. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && next === "\n") i++;
      row.push(cell.trim());
      if (row.some((c) => c)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell || row.length) {
    row.push(cell.trim());
    if (row.some((c) => c)) rows.push(row);
  }
  return rows;
}

/** Asia/Karachi is fixed UTC+5 year-round — same assumption as cutover.ts. */
const PKT_OFFSET_HOURS = 5;

function parseSheetPktDatetime(raw) {
  if (!raw) return null;
  // Hours/minutes/seconds are not zero-padded in this export (e.g. "2026-08-14 8:25").
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/.exec(
    raw.trim()
  );
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const utcMs =
    Date.UTC(+y, +mo - 1, +d, +h, +mi, +(s || 0)) - PKT_OFFSET_HOURS * 60 * 60 * 1000;
  return new Date(utcMs);
}

function emailLocalPartToName(email) {
  const local = email.split("@")[0] || "";
  const spaced = local.replace(/[._+-]+/g, " ").trim();
  if (!spaced) return "";
  const titled = spaced
    .split(" ")
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
  return formatHubSpotBenefactorLabel(titled);
}

function firstEmail(raw) {
  if (!raw) return null;
  const first = raw.includes(";") ? raw.split(";")[0].trim() : raw.trim();
  return first.includes("@") ? first : null;
}

console.log(`Fetching ${CSV_URL} ...`);
const res = await fetch(CSV_URL);
if (!res.ok) throw new Error(`Sheet fetch failed: ${res.status}`);
const csvText = await res.text();
console.log(`Fetched ${(csvText.length / 1024 / 1024).toFixed(2)} MB`);

const rows = parseCsv(csvText);
const headers = rows[0];
const idx = {};
headers.forEach((h, i) => {
  if (!(h in idx)) idx[h] = i; // "Ticket ID" appears twice — keep the first
});
console.log(`Parsed ${rows.length - 1} data rows, ${headers.length} columns`);
if (rows.length - 1 < 7000 || headers.length < 200) {
  throw new Error(
    `Sheet looks stale (expected ~7,630 rows / 266 columns, got ${rows.length - 1} / ${headers.length}) — aborting.`
  );
}

const col = (row, name) => (row[idx[name]] ?? "").trim();

let droppedCancelled = 0;
let droppedQaComplaints = 0;
let droppedNoCreateDate = 0;
let droppedPostCutover = 0;
let foldedEngagementVisit = 0;

const tickets = [];

for (let r = 1; r < rows.length; r++) {
  const row = rows[r];

  const status = col(row, "Ticket status");
  if (status === "Cancelled") {
    droppedCancelled++;
    continue;
  }

  const categoryRaw = col(row, "Ticket Category");
  if (categoryRaw === "QA Complaints") {
    droppedQaComplaints++;
    continue;
  }

  const createRaw = col(row, "Create date");
  const createDate = parseSheetPktDatetime(createRaw);
  if (!createDate) {
    droppedNoCreateDate++;
    continue;
  }
  if (createDate.getTime() >= CUTOVER_UTC_MS) {
    droppedPostCutover++;
    continue;
  }

  let categoryForFull = categoryRaw;
  if (categoryRaw === "Engagement Visit") {
    categoryForFull = "Engagement Call";
    foldedEngagementVisit++;
  }
  const category = categoryForFull ? categoryForFull.split(/[\s/]/)[0] : "";
  const categoryFull = categoryForFull || "Unspecified";

  const benefactorName = col(row, "Benefactor Name");
  const benefactorEmail = col(row, "Benefactor Email");
  const allContactEmails = col(row, "All associated contact emails");

  const email = firstEmail(benefactorEmail) ?? firstEmail(allContactEmails);

  let client = benefactorName ? formatHubSpotBenefactorLabel(benefactorName) : "";
  if (!client) {
    const fallbackEmail = firstEmail(benefactorEmail) ?? firstEmail(allContactEmails);
    if (fallbackEmail) client = emailLocalPartToName(fallbackEmail);
  }

  const closedRaw = col(row, "Close date");
  const closedDate = closedRaw ? parseSheetPktDatetime(closedRaw) : null;

  const priorityRaw = col(row, "Priority");
  const priority = priorityRaw === "High" || priorityRaw === "Urgent" ? "urgent" : "normal";

  const hubspotFieldNotes = [
    col(row, "Special Requests / Notes"),
    col(row, "Any Other Requirement/Notes"),
  ]
    .map((v) => stripEmptyHubSpotFormFields(v).trim())
    .filter((v) => v.length > 20);

  const id = col(row, "Ticket ID");

  tickets.push({
    id,
    ticketNumber: `MOH-${id.slice(-5)}`,
    client,
    email,
    city: col(row, "Serving City") || "Other",
    category,
    categoryFull,
    subCategory: col(row, "Ticket Sub Category") || "",
    name: col(row, "Ticket name") || "",
    description: stripEmptyHubSpotFormFields(col(row, "Ticket description")),
    hubspotFieldNotes: hubspotFieldNotes.length ? hubspotFieldNotes : undefined,
    created: formatDisplayDate(createDate.toISOString()),
    closed: closedDate ? formatDisplayDate(closedDate.toISOString()) : null,
    month: formatMonth(createDate.toISOString()),
    priority,
  });
}

const outPath = join(ROOT, "src/data/historical-tickets.json");
writeFileSync(outPath, JSON.stringify(tickets, null, 0));

console.log(`
Cutover: ${CUTOVER_DATE} (Asia/Karachi)
Raw sheet rows:            ${rows.length - 1}
Dropped (Cancelled):       ${droppedCancelled}
Dropped (QA Complaints):   ${droppedQaComplaints}
Dropped (no Create date):  ${droppedNoCreateDate}
Dropped (>= cutover):      ${droppedPostCutover}
Folded Engagement Visit -> Engagement Call: ${foldedEngagementVisit}
Written tickets:           ${tickets.length}
-> ${outPath}
`);
