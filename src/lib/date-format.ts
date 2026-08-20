/**
 * Shared date formatters for every Ticket source (HubSpot live, HubSpot
 * historical sheet, Odoo). All three must produce byte-identical output or
 * the cutover shows up as a fake gap in every time series — see
 * odoo_instruct.md §6. Do not copy-paste these into a mapper; import them.
 *
 * Callers are responsible for handing in a parseable ISO/UTC string —
 * Odoo's naive-UTC timestamps need a "Z" appended first (see
 * integrations/odoo.ts#parseOdooDatetime).
 */

export function formatDisplayDate(iso: string): string {
  if (!iso) return "";
  try {
    const dt = new Date(iso);
    return dt.toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      timeZone: "Asia/Karachi",
    });
  } catch {
    return iso;
  }
}

export function formatMonth(iso: string): string {
  if (!iso) return "";
  try {
    const dt = new Date(iso);
    return dt.toLocaleDateString("en-GB", {
      month: "short",
      year: "numeric",
      timeZone: "Asia/Karachi",
    });
  } catch {
    return "";
  }
}
