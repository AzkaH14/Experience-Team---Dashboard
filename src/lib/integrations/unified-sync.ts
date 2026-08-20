import "server-only";
import type { Ticket } from "../types/ticket";
import { fetchHistoricalTickets } from "./historical-sheet";
import { fetchOdooTickets } from "./odoo-sync";
import { isOdooConfigured } from "./odoo";

function createdTimestamp(t: Ticket): number {
  const ms = Date.parse(t.created);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Union of the frozen historical sheet (< CUTOVER_DATE) and live Odoo
 * (>= CUTOVER_DATE). See odoo_instruct.md §2 for the architecture and §3
 * for why the boundary lives in cutover.ts, not here.
 */
export async function syncAllTickets(): Promise<Ticket[]> {
  const [historical, odoo] = await Promise.all([
    fetchHistoricalTickets(),
    isOdooConfigured() ? fetchOdooTickets() : Promise.resolve<Ticket[]>([]),
  ]);

  return [...historical, ...odoo].sort(
    (a, b) => createdTimestamp(b) - createdTimestamp(a)
  );
}

export function isUnifiedSourceConfigured(): boolean {
  return isOdooConfigured();
}
