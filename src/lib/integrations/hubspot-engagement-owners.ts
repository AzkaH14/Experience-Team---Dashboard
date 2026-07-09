import "server-only";
import type { EngagementEvent } from "../types/engagement-calendar";

/** HubSpot owner IDs — set via env (run: npm run discover:hubspot-owners) */
function envOwner(key: string): string | undefined {
  const v = process.env[key]?.trim();
  return v || undefined;
}

export function hubSpotOwnerLaiba(): string | undefined {
  return envOwner("HUBSPOT_OWNER_LAIBA");
}

export function hubSpotOwnerWajeeha(): string | undefined {
  return envOwner("HUBSPOT_OWNER_WAJEEHA");
}

export function hubSpotOwnerFarwa(): string | undefined {
  return envOwner("HUBSPOT_OWNER_FARWA");
}

function isFarwa(name: string | null | undefined): boolean {
  if (!name?.trim()) return false;
  return /\bfarwa\b/i.test(name);
}

/**
 * Laiba / Seemab / Labeba all schedule through Laiba's HubSpot user.
 * Tickets are first created under this owner ID.
 */
export function resolveHubSpotEngagementCreateOwnerId(): string | undefined {
  return hubSpotOwnerLaiba() ?? hubSpotOwnerWajeeha();
}

/**
 * Clinical assignee after engagement creates the ticket:
 * - Dr Farwa Batool (psychologist) when she is the selected clinician
 * - Dr Wajeeha Hassan for all other doctors / physios / engagement calls
 */
export function resolveHubSpotClinicalOwnerId(event: EngagementEvent): string | undefined {
  if (isFarwa(event.assignedDoctor)) {
    return hubSpotOwnerFarwa() ?? hubSpotOwnerWajeeha();
  }
  return hubSpotOwnerWajeeha() ?? hubSpotOwnerFarwa();
}

export function clinicalOwnerDisplayName(event: EngagementEvent): string {
  return isFarwa(event.assignedDoctor) ? "Dr Farwa Batool" : "Dr Wajeeha Hassan";
}

/** Coordinator who scheduled — named in ticket body/notes (Laiba, Seemab, or Labeba). */
export function engagementCoordinatorLabel(event: EngagementEvent): string {
  const who = event.createdBy?.trim() || event.lead?.trim() || "Engagement team";
  const city = event.city?.trim();
  return city ? `${who} (${city})` : who;
}
