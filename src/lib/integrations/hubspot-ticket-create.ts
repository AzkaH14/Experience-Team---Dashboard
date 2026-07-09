import "server-only";
import type { ClientRegistryRecord } from "../types/client-registry";
import type { EngagementEvent } from "../types/engagement-calendar";
import { ENGAGEMENT_EVENT_TYPE_LABELS } from "../types/engagement-calendar";
import { getReportTicketIndex } from "../reports/ticket-index";
import { normalizeCareCity } from "../reports/care-team";
import { defaultDoctorForCity } from "../engagement/doctors";
import {
  clinicalOwnerDisplayName,
  engagementCoordinatorLabel,
  resolveHubSpotClinicalOwnerId,
  resolveHubSpotEngagementCreateOwnerId,
} from "./hubspot-engagement-owners";

const HUBSPOT_API = "https://api.hubapi.com";

/** HubSpot association: note → ticket */
const NOTE_TO_TICKET_ASSOCIATION_TYPE_ID = 228;

interface PipelineCache {
  pipelineId: string;
  openStageId: string;
  closedStageId: string;
  cancelledStageId: string;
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

export function shouldAutoCreateHubSpotTicket(event: EngagementEvent): boolean {
  if (!isHubSpotTicketCreateEnabled()) return false;
  if (event.hubspotTicketId) return false;
  if (event.status === "cancelled") return false;
  return true;
}

function cityCode(city: string): string {
  const n = normalizeCareCity(city);
  if (n === "Islamabad") return "ISB";
  if (n === "Lahore") return "LHR";
  if (n === "Karachi") return "KHI";
  return city.replace(/\s+/g, "").slice(0, 3).toUpperCase() || "PK";
}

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
    case "outing":
      return {
        category: "Psychologist Call",
        subCategory: "Engagement Calls - In Person",
      };
    case "checkin_call":
      return {
        category: "Psychologist Call",
        subCategory: "Engagement Calls - Online",
      };
    case "other":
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

export function buildHubSpotTicketContent(
  event: EngagementEvent,
  record: ClientRegistryRecord
): string {
  const coordinator = engagementCoordinatorLabel(event);
  const lines = [
    "Scheduled via Mohsyn Engagement Calendar",
    `Engagement coordinator: ${coordinator}`,
    `Family: ${record.benefactor}`,
    `Beneficiary: ${record.beneficiary}`,
    `Type: ${ENGAGEMENT_EVENT_TYPE_LABELS[event.type]}`,
    `Date: ${event.date}${event.time ? ` at ${event.time}` : ""}`,
  ];
  if (event.assignedDoctor) {
    lines.push(`City clinician (see doctor_name): ${event.assignedDoctor}`);
  }
  if (event.title?.trim()) lines.push(`Title: ${event.title.trim()}`);
  if (event.notes?.trim()) lines.push(`Notes: ${event.notes.trim()}`);
  lines.push(`Calendar event id: ${event.id}`);
  return lines.join("\n");
}

function resolveDoctorName(
  event: EngagementEvent,
  record: ClientRegistryRecord
): string | undefined {
  const assigned =
    event.assignedDoctor?.trim() ||
    (event.type === "doctor_call" ? defaultDoctorForCity(record.city) : "");
  return assigned || undefined;
}

async function hubspotFetch<T>(path: string, init?: RequestInit): Promise<T> {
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

async function resolvePipelineStages(): Promise<{
  pipelineId: string;
  openStageId: string;
  closedStageId: string;
  cancelledStageId: string;
}> {
  const pipelineEnv = process.env.HUBSPOT_TICKET_PIPELINE_ID?.trim();
  const openEnv = process.env.HUBSPOT_TICKET_STAGE_ID?.trim();
  const closedEnv = process.env.HUBSPOT_TICKET_CLOSED_STAGE_ID?.trim();
  const cancelledEnv = process.env.HUBSPOT_TICKET_CANCELLED_STAGE_ID?.trim();

  if (pipelineEnv && openEnv && closedEnv) {
    return {
      pipelineId: pipelineEnv,
      openStageId: openEnv,
      closedStageId: closedEnv,
      cancelledStageId: cancelledEnv ?? closedEnv,
    };
  }

  const cached = globalCache.__mohsynHsPipeline;
  if (cached && Date.now() - cached.fetchedAt < 3600_000) {
    return {
      pipelineId: cached.pipelineId,
      openStageId: cached.openStageId,
      closedStageId: cached.closedStageId,
      cancelledStageId: cached.cancelledStageId,
    };
  }

  const data = await hubspotFetch<{
    results?: Array<{
      id: string;
      stages?: Array<{
        id: string;
        label?: string;
        metadata?: { ticketState?: string };
      }>;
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

  const closedStage =
    pipeline.stages.find(
      (s) =>
        s.metadata?.ticketState === "CLOSED" && /^closed$/i.test(s.label ?? "")
    ) ??
    pipeline.stages.find((s) => s.metadata?.ticketState === "CLOSED") ??
    pipeline.stages[pipeline.stages.length - 1];

  const cancelledStage =
    pipeline.stages.find((s) => /cancel/i.test(s.label ?? "")) ?? closedStage;

  const result = {
    pipelineId: pipeline.id,
    openStageId: openStage.id,
    closedStageId: closedStage.id,
    cancelledStageId: cancelledStage.id,
  };
  globalCache.__mohsynHsPipeline = { ...result, fetchedAt: Date.now() };
  return result;
}

function buildTicketProperties(
  event: EngagementEvent,
  record: ClientRegistryRecord,
  pipelineId: string,
  stageId: string,
  ownerId?: string
): Record<string, string> {
  const { category, subCategory } = hubSpotCategoryForEvent(event.type);
  const doctor = resolveDoctorName(event, record);
  const resolvedOwner = ownerId ?? resolveHubSpotClinicalOwnerId(event);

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

  if (resolvedOwner) properties.hubspot_owner_id = resolvedOwner;
  if (doctor) properties.doctor_name = doctor;

  return properties;
}

async function assignTicketClinicalOwner(
  ticketId: string,
  event: EngagementEvent,
  record: ClientRegistryRecord
): Promise<void> {
  const createOwner = resolveHubSpotEngagementCreateOwnerId();
  const clinicalOwner = resolveHubSpotClinicalOwnerId(event);
  if (!clinicalOwner || clinicalOwner === createOwner) return;

  await hubspotFetch(`/crm/v3/objects/tickets/${ticketId}`, {
    method: "PATCH",
    body: JSON.stringify({
      properties: { hubspot_owner_id: clinicalOwner },
    }),
  });

  const doctor = resolveDoctorName(event, record);
  const lines = [
    `[Engagement Calendar] Scheduled by ${engagementCoordinatorLabel(event)} via Laiba's HubSpot.`,
    `Assigned to ${clinicalOwnerDisplayName(event)}.`,
  ];
  if (doctor && !isFarwaDoctorName(doctor)) {
    lines.push(`City clinician (doctor_name): ${doctor}`);
  }
  await appendHubSpotTicketNote(ticketId, lines.join("\n"));
}

function isFarwaDoctorName(name: string): boolean {
  return /\bfarwa\b/i.test(name);
}

export async function appendHubSpotTicketNote(
  ticketId: string,
  body: string
): Promise<void> {
  if (!getToken() || !ticketId || !body.trim()) return;

  await hubspotFetch("/crm/v3/objects/notes", {
    method: "POST",
    body: JSON.stringify({
      properties: {
        hs_timestamp: new Date().toISOString(),
        hs_note_body: body.trim(),
      },
      associations: [
        {
          to: { id: ticketId },
          types: [
            {
              associationCategory: "HUBSPOT_DEFINED",
              associationTypeId: NOTE_TO_TICKET_ASSOCIATION_TYPE_ID,
            },
          ],
        },
      ],
    }),
  });
}

function calendarNoteBody(event: EngagementEvent): string | null {
  const parts: string[] = [
    `[Engagement Calendar] ${engagementCoordinatorLabel(event)}`,
    `${ENGAGEMENT_EVENT_TYPE_LABELS[event.type]} · ${event.date}${event.time ? ` ${event.time}` : ""}`,
  ];
  if (event.assignedDoctor?.trim()) {
    parts.push(`City clinician: ${event.assignedDoctor.trim()}`);
  }
  if (event.title?.trim()) parts.push(`Title: ${event.title.trim()}`);
  if (event.notes?.trim()) parts.push(event.notes.trim());
  return parts.join("\n");
}

export async function syncCalendarNotesToHubSpot(
  ticketId: string,
  event: EngagementEvent,
  options?: { previousNotes?: string | null; isCreate?: boolean }
): Promise<void> {
  const notesChanged =
    (event.notes?.trim() ?? "") !== (options?.previousNotes?.trim() ?? "");
  if (!options?.isCreate && !notesChanged) return;

  const body = calendarNoteBody(event);
  if (!body) return;

  await appendHubSpotTicketNote(ticketId, body);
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

  const { pipelineId, openStageId } = await resolvePipelineStages();
  const createOwner = resolveHubSpotEngagementCreateOwnerId();
  const properties = buildTicketProperties(
    event,
    record,
    pipelineId,
    openStageId,
    createOwner
  );

  const created = await hubspotFetch<{ id: string }>("/crm/v3/objects/tickets", {
    method: "POST",
    body: JSON.stringify({ properties }),
  });

  try {
    await assignTicketClinicalOwner(created.id, event, record);
    await syncCalendarNotesToHubSpot(created.id, event, { isCreate: true });
  } catch (e) {
    console.warn("HubSpot note/assign on create failed:", e);
  }

  return {
    id: created.id,
    ticketNumber: `MOH-${created.id.slice(-5)}`,
  };
}

export async function updateHubSpotTicketFromEngagementEvent(
  hubspotTicketId: string,
  event: EngagementEvent,
  record: ClientRegistryRecord,
  options?: {
    previousNotes?: string | null;
    previousStatus?: EngagementEvent["status"];
    previousAssignedDoctor?: string | null;
  }
): Promise<void> {
  if (!getToken() || !hubspotTicketId) return;

  const { pipelineId, openStageId, closedStageId, cancelledStageId } =
    await resolvePipelineStages();

  let stageId = openStageId;
  if (event.status === "completed") stageId = closedStageId;
  if (event.status === "cancelled") stageId = cancelledStageId;

  const properties = buildTicketProperties(
    event,
    record,
    pipelineId,
    stageId,
    resolveHubSpotClinicalOwnerId(event)
  );

  await hubspotFetch(`/crm/v3/objects/tickets/${hubspotTicketId}`, {
    method: "PATCH",
    body: JSON.stringify({ properties }),
  });

  const doctorChanged =
    options?.previousAssignedDoctor !== undefined &&
    (event.assignedDoctor?.trim() ?? "") !==
      (options.previousAssignedDoctor?.trim() ?? "");
  if (doctorChanged) {
    try {
      await assignTicketClinicalOwner(hubspotTicketId, event, record);
    } catch (e) {
      console.warn("HubSpot clinical reassignment failed:", e);
    }
  }

  try {
    await syncCalendarNotesToHubSpot(hubspotTicketId, event, {
      previousNotes: options?.previousNotes ?? null,
    });
  } catch (e) {
    console.warn("HubSpot note on update failed:", e);
  }
}

export function hubSpotTicketUrl(ticketId: string): string | null {
  const portal = process.env.HUBSPOT_PORTAL_ID?.trim();
  if (!portal || !ticketId) return null;
  return `https://app.hubspot.com/contacts/${portal}/ticket/${ticketId}`;
}
