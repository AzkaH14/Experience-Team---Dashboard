import { matchRegistryRecord, namesMatch, normalizeRegistryName } from "../client-registry/name-match";
import type { ClientRegistryRecord } from "../types/client-registry";
import type { Ticket } from "../types/ticket";

const BENEFICIARY_SKIP = new Set(["tbc", "—", "-", "n/a", "na", "unknown", ""]);

/** Split registry beneficiary field into individual names */
export function parseBeneficiaryNames(beneficiary: string): string[] {
  const raw = beneficiary.trim();
  if (!raw || BENEFICIARY_SKIP.has(raw.toLowerCase())) return [];

  const parts = raw
    .split(/\s*(?:\/|&|,|;|\band\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);

  return [...new Set(parts)];
}

export function getTicketsForRegistryRecord(
  record: ClientRegistryRecord,
  tickets: Ticket[],
  registry?: ClientRegistryRecord[]
): Ticket[] {
  const pool = registry ?? [record];
  return tickets.filter((t) => matchRegistryRecord(t.client, pool)?.id === record.id);
}

/** Whether ticket text references a specific family member */
export function ticketMentionsPerson(ticket: Ticket, personName: string): boolean {
  const person = personName.trim();
  if (!person) return false;

  const haystack = [ticket.name, ticket.description, ticket.subCategory, ticket.client]
    .filter(Boolean)
    .join(" ");

  if (namesMatch(haystack, person)) return true;

  const personNorm = normalizeRegistryName(person);
  const tokens = personNorm.split(" ").filter((t) => t.length > 2);
  if (!tokens.length) return false;

  const hayNorm = normalizeRegistryName(haystack);
  let hits = 0;
  for (const token of tokens) {
    if (hayNorm.includes(token)) hits++;
  }
  return hits >= Math.min(2, tokens.length);
}
