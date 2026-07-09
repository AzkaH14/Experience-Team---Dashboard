import type { ClientRegistryRecord } from "../types/client-registry";
import { ENGAGEMENT_CITIES } from "./team";

const CALENDAR_CITY_SET = new Set<string>(ENGAGEMENT_CITIES);

/** Clients the engagement calendar can schedule touchpoints for */
export const CALENDAR_ELIGIBLE_STATUSES = new Set<ClientRegistryRecord["status"]>([
  "active",
  "pause",
  "gratis",
]);

export function engagementCitiesFor(record: ClientRegistryRecord): string[] {
  const cities = record.engagementCities?.length
    ? record.engagementCities
    : [record.city];
  return cities.filter((c) => CALENDAR_CITY_SET.has(c));
}

export function isCalendarEligibleClient(record: ClientRegistryRecord): boolean {
  return (
    CALENDAR_ELIGIBLE_STATUSES.has(record.status) &&
    engagementCitiesFor(record).length > 0
  );
}

/** City shown on a row and used for coordinator permissions when a city tab is selected */
export function calendarRowCity(
  record: ClientRegistryRecord,
  filterCity: string
): ClientRegistryRecord["city"] {
  if (filterCity !== "all") {
    const match = engagementCitiesFor(record).find((c) => c === filterCity);
    if (match) return match as ClientRegistryRecord["city"];
  }
  return record.city;
}
