import "server-only";
import type { ClientRegistryRecord } from "../types/client-registry";
import type { EngagementEvent } from "../types/engagement-calendar";
import { ENGAGEMENT_EVENT_TYPE_LABELS } from "../types/engagement-calendar";
import { getReportTicketIndex } from "../reports/ticket-index";
import { normalizeCareCity } from "../reports/care-team";
import { defaultDoctorForCity } from "../engagement/doctors";

const HUBSPOT_API = "https://api.hubapi.com";

interface PipelineCache {
  pipelineId: string;
  stageId: string;
  fetchedAt: number;
}

const globalCache = globalThis as unknown as {
  __mohsynHsPipeline?: PipelineCache;
};

function getToken(): string | undefined {
  return process.env.HUBSPOT_ACCESS_TOKEN?.trim() || undefined;
}

export function isHubSpotTicketCreateEnabled(): boolean {
  return (
    process.env.HUBSPOT_AUTO_CREATE_ENGAGEMENT_TICKETS === "true" &&
    Boolean(getToken())
  );
}

const AUTO_CREATE_TYPES = new Set<EngagementEvent["type"]>([
  "doctor_call",
  "checkin_call",
  "visit",
]);

export function shouldAutoCreateHubSpotTicket(event: EngagementEvent): boolean {
  if (!isHubSpotTicketCreateEnabled()) return false;
  if (event.hubspotTicketId) return false;
  if (event.status === "cancelled") return false;
  return AUTO_CREATE_TYPES.has(event.type);
}

function cityCode(city: string): string {
  const n = normalizeCareCity(city);
  if (n === "Islamabad") return "ISB";
  if (n === "Lahore") return "LHR";
  if (n === "Karachi") return "KHI";
  return city.replace(/\s+/g, "").slice(0, 3).toUpperCase() || "PK";
}

/** HubSpot benefactor_name — match existing ticket client strings when possible */
export function resolveHubSpotBenefactorName(record: ClientRegistryRecord): string {
  const tickets = getReportTicketIndex().byRegistryId.get(record.id) ?? [];
  if (tickets.length > 0) {
    const counts = new Map<string, number>();
    for (const t of tickets) {
      const key = t.client?.trim();
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best) return best[0];
  }
  for (const alias of [record.benefactor, ...record.aliases]) {
    if (alias?.trim()) return alias.replace(/\s+/g, "");
  }
  return record.benefactor.replace(/\s+/g, "");
}

function hubSpotCategoryForEvent(
  type: EngagementEvent["type"]
): { category: string; subCategory: string } {
  switch (type) {
    case "doctor_call":
      return {
        category: "Psychologist Call",
        subCategory: "Doctor Calls",
      };
    case "visit":
      return {
        category: "Psychologist Call",
        subCategory: "Engagement Calls - In Person",
      };
    case "checkin_call":
    default:
      return {
        category: "Psychologist Call",
        subCategory: "Engagement Calls - Online",
      };
  }
}

function displayPerson(record: ClientRegistryRecord): string {
  const ben = record.beneficiary?.trim();
  if (ben && ben !== "TBC" && !/^tbc$/i.test(ben)) {
    const first = ben.split(/\s*(?:\/|&|,)\s*/)[0]?.trim();
    if (first) return first;
  }
  return record.benefactor;
}

export function buildHubSpotTicketSubject(
  event: EngagementEvent,
  record: ClientRegistryRecord
): string {
  const who = displayPerson(record);
  const code = cityCode(record.city);
  switch (event.type) {
    case "doctor_call":
      return `Doctor call check-in- ${who}- ${code}`;
    case "checkin_call":
      return `Psychologist call- ${who}`;
    case "visit":
      return `Engagement visit- ${who}- ${code}`;
    case "outing":
      return `Outing- ${who}- ${code}`;
    default:
      return event.title?.trim() || `Engagement- ${who}- ${code}`;
  }
}

function buildHubSpotTicketContent(
  event: EngagementEvent,
  record: ClientRegistryRecord
): string {
  const lines = [
    "Scheduled via Mohsyn Engagement Calendar",
    `Coordinator: ${event.createdBy || event.lead}`,
    `Family: ${record.benefactor}`,
    `Beneficiary: ${record.beneficiary}`,
    `Type: ${ENGAGEMENT_EVENT_TYPE_LABELS[event.type]}`,
    `Date: ${event.date}${event.time ? ` at ${event.time}` : ""}`,
  ];
  if (event.assignedDoctor) lines.push(`Doctor: ${event.assignedDoctor}`);
  if (event.title?.trim()) lines.push(`Title: ${event.title.trim()}`);
  if (event.notes?.trim()) lines.push(`Notes: ${event.notes.trim()}`);
  lines.push(`Calendar event id: ${event.id}`);
  return lines.join("\n");
}

async function hubspotFetch<T>(
  path: string,
  init?: RequestInit
): Promise<T> {
  const token = getToken();
  if (!token) throw new Error("HUBSPOT_ACCESS_TOKEN not configured");

  const res = await fetch(`${HUBSPOT_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`HubSpot ${path} failed: ${res.status} ${await res.text()}`);
  }
  return res.json() as Promise<T>;
}

async function resolvePipelineStage(): Promise<{ pipelineId: string; stageId: string }> {
  const pipelineEnv = process.env.HUBSPOT_TICKET_PIPELINE_ID?.trim();
  const stageEnv = process.env.HUBSPOT_TICKET_STAGE_ID?.trim();
  if (pipelineEnv && stageEnv) {
    return { pipelineId: pipelineEnv, stageId: stageEnv };
  }

  const cached = globalCache.__mohsynHsPipeline;
  if (cached && Date.now() - cached.fetchedAt < 3600_000) {
    return { pipelineId: cached.pipelineId, stageId: cached.stageId };
  }

  const data = await hubspotFetch<{
    results?: Array<{
      id: string;
      label?: string;
      stages?: Array<{ id: string; label?: string; metadata?: { ticketState?: string } }>;
    }>;
  }>("/crm/v3/pipelines/tickets");

  const pipeline = data.results?.[0];
  if (!pipeline?.stages?.length) {
    throw new Error("No HubSpot ticket pipeline found");
  }

  const openStage =
    pipeline.stages.find((s) => s.metadata?.ticketState === "OPEN") ??
    pipeline.stages.find((s) => /new|open/i.test(s.label ?? "")) ??
    pipeline.stages[0];

  const result = { pipelineId: pipeline.id, stageId: openStage.id };
  globalCache.__mohsynHsPipeline = { ...result, fetchedAt: Date.now() };
  return result;
}

export interface HubSpotTicketCreateResult {
  id: string;
  ticketNumber: string;
}

export async function createHubSpotTicketFromEngagementEvent(
  event: EngagementEvent,
  record: ClientRegistryRecord
): Promise<HubSpotTicketCreateResult | null> {
  if (!shouldAutoCreateHubSpotTicket(event)) return null;

  const { pipelineId, stageId } = await resolvePipelineStage();
  const { category, subCategory } = hubSpotCategoryForEvent(event.type);
  const doctor =
    event.assignedDoctor?.trim() ||
    (event.type === "doctor_call" ? defaultDoctorForCity(record.city) : "");

  const properties: Record<string, string> = {
    subject: buildHubSpotTicketSubject(event, record),
    content: buildHubSpotTicketContent(event, record),
    hs_pipeline: pipelineId,
    hs_pipeline_stage: stageId,
    ticket_category: category,
    ticket_sub_category: subCategory,
    benefactor_name: resolveHubSpotBenefactorName(record),
    serving_city: record.city,
    hs_ticket_priority: "normal",
  };

  if (doctor) properties.doctor_name = doctor;

  const created = await hubspotFetch<{ id: string }>("/crm/v3/objects/tickets", {
    method: "POST",
    body: JSON.stringify({ properties }),
  });

  return {
    id: created.id,
    ticketNumber: `MOH-${created.id.slice(-5)}`,
  };
}

export async function updateHubSpotTicketFromEngagementEvent(
  hubspotTicketId: string,
  event: EngagementEvent,
  record: ClientRegistryRecord
): Promise<void> {
  if (!getToken() || !hubspotTicketId) return;

  const properties: Record<string, string> = {
    content: buildHubSpotTicketContent(event, record),
    subject: buildHubSpotTicketSubject(event, record),
  };

  if (event.assignedDoctor?.trim()) {
    properties.doctor_name = event.assignedDoctor.trim();
  }

  await hubspotFetch(`/crm/v3/objects/tickets/${hubspotTicketId}`, {
    method: "PATCH",
    body: JSON.stringify({ properties }),
  });
}

export function hubSpotTicketUrl(ticketId: string): string | null {
  const portal = process.env.HUBSPOT_PORTAL_ID?.trim();
  if (!portal || !ticketId) return null;
  return `https://app.hubspot.com/contacts/${portal}/ticket/${ticketId}`;
}
