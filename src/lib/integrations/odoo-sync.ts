import "server-only";
import { searchRead, m2oId, m2oName, parseOdooDatetime } from "./odoo";
import type { Many2One } from "./odoo";
import { CUTOVER_UTC } from "../cutover";
import { formatDisplayDate, formatMonth } from "../date-format";
import type { Ticket } from "../types/ticket";

const FIELD_SERVICE_PROJECT_ID = 2;

const CITY_FIXES: Record<string, string> = {
  Faislabad: "Faisalabad",
};

interface OdooTaskRow {
  id: number;
  name: string | false;
  create_date: string | false;
  date_end: string | false;
  priority: string | false;
  partner_id: Many2One;
  partner_city: string | false;
  category_id: Many2One;
  subcategory_id: Many2One;
  description: string | false;
}

interface OdooPartnerRow {
  id: number;
  email: string | false;
}

/**
 * Odoo's HTML editor embeds undo-history noise as `data-last-history-steps`
 * attributes on wrapper elements — drop those elements entirely, then strip
 * remaining tags. See odoo_instruct.md §5.2.
 */
function stripOdooHtml(html: string | false): string {
  if (!html) return "";
  let text = html;
  text = text.replace(
    /<[^>]+data-last-history-steps[^>]*>[\s\S]*?<\/[a-zA-Z0-9]+>/gi,
    " "
  );
  text = text.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<\/(p|div|li)>/gi, "\n");
  text = text.replace(/<[^>]+>/g, "");
  text = text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  return text
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeCity(city: string | false): string {
  if (!city) return "Other";
  return CITY_FIXES[city] ?? city;
}

function normalizePriority(priority: string | false): "urgent" | "normal" {
  return priority === "2" || priority === "3" ? "urgent" : "normal";
}

function toDisplayDate(value: string | false): string {
  const dt = parseOdooDatetime(value || null);
  return dt ? formatDisplayDate(dt.toISOString()) : "";
}

function toMonth(value: string | false): string {
  const dt = parseOdooDatetime(value || null);
  return dt ? formatMonth(dt.toISOString()) : "";
}

async function fetchPartnerEmails(
  partnerIds: number[]
): Promise<Map<number, string | null>> {
  const emailById = new Map<number, string | null>();
  if (!partnerIds.length) return emailById;

  const partners = await searchRead<OdooPartnerRow>(
    "res.partner",
    [["id", "in", partnerIds]],
    { fields: ["email"], limit: 2000 }
  );

  for (const p of partners) {
    emailById.set(p.id, p.email || null);
  }
  return emailById;
}

function mapOdooTaskToTicket(
  task: OdooTaskRow,
  emailById: Map<number, string | null>
): Ticket {
  const catFull = m2oName(task.category_id);
  const partnerId = m2oId(task.partner_id);

  return {
    id: `odoo-${task.id}`,
    ticketNumber: `MOH-${String(task.id).slice(-5)}`,
    client: m2oName(task.partner_id) ?? "",
    email: partnerId !== null ? emailById.get(partnerId) ?? null : null,
    city: normalizeCity(task.partner_city),
    category: catFull ? catFull.split(/[\s/]/)[0] : "",
    categoryFull: catFull || "Unspecified",
    subCategory: m2oName(task.subcategory_id) ?? "",
    name: task.name || "",
    description: stripOdooHtml(task.description),
    created: toDisplayDate(task.create_date),
    closed: task.date_end ? toDisplayDate(task.date_end) : null,
    month: toMonth(task.create_date),
    priority: normalizePriority(task.priority),
  };
}

export async function fetchOdooTickets(): Promise<Ticket[]> {
  const tasks = await searchRead<OdooTaskRow>(
    "project.task",
    [
      ["project_id", "=", FIELD_SERVICE_PROJECT_ID],
      ["create_date", ">=", CUTOVER_UTC],
    ],
    {
      fields: [
        "name",
        "create_date",
        "date_end",
        "priority",
        "partner_id",
        "partner_city",
        "category_id",
        "subcategory_id",
        "description",
      ],
      limit: 20000,
      order: "create_date desc",
    }
  );

  const partnerIds = [
    ...new Set(
      tasks.map((t) => m2oId(t.partner_id)).filter((id): id is number => id !== null)
    ),
  ];
  const emailById = await fetchPartnerEmails(partnerIds);

  return tasks.map((task) => mapOdooTaskToTicket(task, emailById));
}
