import "server-only";
import type { AnalyticsData } from "../analytics-data";
import type { Ticket } from "../types/ticket";
import { matchRegistryRecord } from "./name-match";
import { getSacredRegistryIncludingCancelled } from "./store";

function isCancelledHubSpotClient(name: string): boolean {
  const match = matchRegistryRecord(name, getSacredRegistryIncludingCancelled());
  return Boolean(match && match.status === "cancelled");
}

/** Drop cancelled sacred families so QoL / KPIs / lists match the live portfolio. */
export function filterCancelledAnalyticsClients(data: AnalyticsData): AnalyticsData {
  const clients = data.clients.filter((c) => !isCancelledHubSpotClient(c.client));
  const topClients = data.topClients.filter((c) => !isCancelledHubSpotClient(c.client));
  const removedTickets = data.clients
    .filter((c) => isCancelledHubSpotClient(c.client))
    .reduce((sum, c) => sum + c.tickets, 0);

  return {
    ...data,
    clients,
    topClients,
    kpis: {
      ...data.kpis,
      uniqueClients: clients.length,
      totalTickets: Math.max(0, data.kpis.totalTickets - removedTickets),
    },
  };
}

export function filterCancelledTickets(tickets: Ticket[]): Ticket[] {
  return tickets.filter((t) => !isCancelledHubSpotClient(t.client));
}
