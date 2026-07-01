import "server-only";
import { getLiveTickets } from "./data-source";
import type { Ticket } from "./types/ticket";

export type { Ticket };

function clientKey(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim();
}

let indexRef: Ticket[] | null = null;
let byClient = new Map<string, Ticket[]>();

function rebuildIndex(tickets: Ticket[]) {
  if (tickets === indexRef) return;
  byClient = new Map();
  for (const t of tickets) {
    const key = clientKey(t.client);
    const list = byClient.get(key);
    if (list) list.push(t);
    else byClient.set(key, [t]);
  }
  indexRef = tickets;
}

export function invalidateTicketIndex(): void {
  indexRef = null;
  byClient = new Map();
}

export function getTicketsData(): Ticket[] {
  return getLiveTickets();
}

export function getTicketsByClient(client: string): Ticket[] {
  const tickets = getLiveTickets();
  rebuildIndex(tickets);
  return byClient.get(clientKey(client)) ?? [];
}

export function getClientTicketStats(client: string) {
  const tickets = getTicketsByClient(client);
  const categories: Record<string, number> = {};
  const subCategories: Record<string, number> = {};
  let urgentCount = 0;

  for (const t of tickets) {
    categories[t.categoryFull] = (categories[t.categoryFull] ?? 0) + 1;
    subCategories[t.subCategory] = (subCategories[t.subCategory] ?? 0) + 1;
    if (t.priority === "urgent") urgentCount++;
  }

  return { tickets, categories, subCategories, urgentCount };
}
