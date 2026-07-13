import "server-only";
import type { ClientRegistryRecord } from "../types/client-registry";
import type { EngagementCity } from "../types/engagement";
import { matchRegistryRecord } from "../client-registry/name-match";
import { getSacredRegistryIncludingCancelled } from "../client-registry/store";

export interface EngagementClientMeta {
  registryId: string | null;
  benefactor: string;
  city: Exclude<EngagementCity, "all"> | "Other";
  status: ClientRegistryRecord["status"] | "unknown";
  isPaused: boolean;
  isGratis: boolean;
  isCancelled: boolean;
}

export function registryCityToEngagement(
  city: ClientRegistryRecord["city"]
): Exclude<EngagementCity, "all"> | "Other" {
  if (city === "Islamabad" || city === "Karachi" || city === "Lahore") return city;
  return "Other";
}

export function normalizeEngagementCity(city: string): Exclude<EngagementCity, "all"> | "Other" {
  const c = (city ?? "").trim().toLowerCase();
  if (c.includes("islamabad") || c.includes("rawalpindi")) return "Islamabad";
  if (c.includes("karachi")) return "Karachi";
  if (c.includes("lahore")) return "Lahore";
  return "Other";
}

/** Sacred registry is source of truth for city + pause/gratis/cancelled status */
export function resolveEngagementClientMeta(hubspotClientName: string): EngagementClientMeta {
  const registry = getSacredRegistryIncludingCancelled();
  const match = matchRegistryRecord(hubspotClientName, registry);

  if (match) {
    return {
      registryId: match.id,
      benefactor: match.benefactor,
      city: registryCityToEngagement(match.city),
      status: match.status,
      isPaused: match.status === "pause",
      isGratis: match.status === "gratis",
      isCancelled: match.status === "cancelled",
    };
  }

  return {
    registryId: null,
    benefactor: hubspotClientName,
    city: "Other",
    status: "unknown",
    isPaused: false,
    isGratis: false,
    isCancelled: false,
  };
}

export function engagementCityMatches(
  filter: EngagementCity,
  meta: EngagementClientMeta,
  analyticsCity: string
): boolean {
  if (filter === "all") return true;
  const city = meta.registryId ? meta.city : normalizeEngagementCity(analyticsCity);
  return city === filter;
}
