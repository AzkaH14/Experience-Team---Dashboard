import "server-only";
import historicalTicketsJson from "@/data/historical-tickets.json";
import type { Ticket } from "../types/ticket";

/**
 * The HubSpot historical export is finished history — it never gains a row.
 * Reading the frozen JSON is instant and avoids fetching a multi-MB CSV on
 * every request. Regenerate with `npx tsx scripts/rebuild-historical.mjs`
 * if the sheet's contents genuinely change. See odoo_instruct.md §4.4.
 */
export async function fetchHistoricalTickets(): Promise<Ticket[]> {
  return historicalTicketsJson as Ticket[];
}
