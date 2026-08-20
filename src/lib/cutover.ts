/**
 * HubSpot → Odoo boundary. Historical sheet supplies < CUTOVER, Odoo supplies >= CUTOVER.
 *
 * 15 Aug 2026 is where HubSpot actually stopped: sheet volume collapses
 * 31 → 1 on this day while Odoo jumps 22 → 52. Aug 8-14 is a double-entry
 * window served by the sheet, which is the more complete source there.
 * Verified 20 Aug 2026 — see odoo_instruct.md §3.
 *
 * This is the ONLY place a boundary date may be defined. Both loaders
 * (historical-sheet.ts, odoo-sync.ts) must import from here.
 */

const DEFAULT_CUTOVER_DATE = "2026-08-15";

/** Asia/Karachi has a fixed UTC+5 offset year-round (no DST). */
const CUTOVER_TZ_OFFSET_HOURS = 5;

export const CUTOVER_DATE =
  process.env.MOHSYN_CUTOVER_DATE?.trim() || DEFAULT_CUTOVER_DATE;

export const CUTOVER_TZ = "Asia/Karachi";

/**
 * The cutover instant expressed as a naive-UTC "YYYY-MM-DD HH:mm:ss" string —
 * the literal form Odoo's domain filters expect (see odoo_instruct.md §3.3).
 * "2026-08-15 00:00 PKT" -> "2026-08-14 19:00:00" UTC.
 */
export const CUTOVER_UTC = toOdooUtcMidnight(CUTOVER_DATE);

function toOdooUtcMidnight(dateStr: string): string {
  const [year, month, day] = dateStr.split("-").map(Number);
  const utcMs =
    Date.UTC(year, month - 1, day, 0, 0, 0) -
    CUTOVER_TZ_OFFSET_HOURS * 60 * 60 * 1000;
  const dt = new Date(utcMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())} ${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}`;
}

/** The cutover instant as an epoch ms, for comparing against parsed Date objects. */
export const CUTOVER_UTC_MS = new Date(
  `${CUTOVER_UTC.replace(" ", "T")}Z`
).getTime();
