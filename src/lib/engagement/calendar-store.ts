import "server-only";
import { writeFileSync } from "fs";
import path from "path";
import calendarJson from "@/data/engagement-calendar.json";
import type {
  EngagementEvent,
  EngagementEventInput,
} from "../types/engagement-calendar";
import { getSacredRegistry } from "../client-registry/store";
import { getCityLead } from "./team";
import {
  appendSheetEvent,
  deleteSheetEvent,
  isCalendarSheetConfigured,
  listSheetEvents,
  updateSheetEvent,
} from "../integrations/calendar-sheet";

interface CalendarFile {
  version: number;
  description?: string;
  events: EngagementEvent[];
}

export type CalendarStorageMode = "sheet" | "memory";

export function getCalendarStorageMode(): CalendarStorageMode {
  return isCalendarSheetConfigured() ? "sheet" : "memory";
}

const CALENDAR_JSON_PATH = path.join(
  process.cwd(),
  "src/data/engagement-calendar.json"
);

// Persist across HMR / route invocations within a single server instance.
const globalStore = globalThis as unknown as {
  __mohsynCalendarEvents?: EngagementEvent[];
};

function loadLocalEvents(): EngagementEvent[] {
  if (!globalStore.__mohsynCalendarEvents) {
    const file = calendarJson as CalendarFile;
    globalStore.__mohsynCalendarEvents = [...(file.events ?? [])];
  }
  return globalStore.__mohsynCalendarEvents;
}

/** Best-effort disk persistence — silently no-ops on read-only hosts (Vercel). */
function persistLocal(events: EngagementEvent[]): void {
  const payload: CalendarFile = {
    version: (calendarJson as CalendarFile).version ?? 1,
    description: (calendarJson as CalendarFile).description,
    events,
  };
  try {
    writeFileSync(CALENDAR_JSON_PATH, JSON.stringify(payload, null, 2));
  } catch (e) {
    console.warn("Could not persist engagement-calendar.json:", e);
  }
}

function makeId(): string {
  return `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Build a full event record from raw input (shared by all backends). */
function buildEvent(input: EngagementEventInput): EngagementEvent {
  const record = getSacredRegistry().find((r) => r.id === input.registryId);
  if (!record) throw new Error(`Unknown client: ${input.registryId}`);

  const now = new Date().toISOString();
  return {
    id: makeId(),
    registryId: record.id,
    clientLabel: record.benefactor,
    city: record.city,
    lead: getCityLead(record.city),
    type: input.type,
    title: input.title?.trim() ?? "",
    notes: input.notes?.trim() ?? "",
    date: input.date,
    time: input.time?.trim() ? input.time.trim() : null,
    status: input.status ?? "planned",
    rescheduledFrom: null,
    createdBy: input.createdBy?.trim() || getCityLead(record.city),
    createdAt: now,
    updatedAt: now,
  };
}

export interface EngagementEventPatch {
  type?: EngagementEvent["type"];
  title?: string;
  notes?: string;
  date?: string;
  time?: string | null;
  status?: EngagementEvent["status"];
}

function applyPatch(existing: EngagementEvent, patch: EngagementEventPatch): EngagementEvent {
  const dateChanged = patch.date != null && patch.date !== existing.date;
  return {
    ...existing,
    type: patch.type ?? existing.type,
    title: patch.title != null ? patch.title.trim() : existing.title,
    notes: patch.notes != null ? patch.notes.trim() : existing.notes,
    date: patch.date ?? existing.date,
    time:
      patch.time !== undefined
        ? patch.time?.trim()
          ? patch.time.trim()
          : null
        : existing.time,
    status:
      patch.status ??
      (dateChanged && existing.status === "planned" ? "rescheduled" : existing.status),
    rescheduledFrom: dateChanged
      ? existing.rescheduledFrom ?? existing.date
      : existing.rescheduledFrom,
    updatedAt: new Date().toISOString(),
  };
}

function sortEvents(events: EngagementEvent[]): EngagementEvent[] {
  return [...events].sort((a, b) => {
    const byDate = a.date.localeCompare(b.date);
    if (byDate !== 0) return byDate;
    return (a.time ?? "").localeCompare(b.time ?? "");
  });
}

// ---- Public async API (Sheets when configured, else in-memory/JSON) ----

export async function getAllEvents(): Promise<EngagementEvent[]> {
  if (isCalendarSheetConfigured()) {
    return sortEvents(await listSheetEvents());
  }
  return sortEvents(loadLocalEvents());
}

export async function addEvent(input: EngagementEventInput): Promise<EngagementEvent> {
  const event = buildEvent(input);
  if (isCalendarSheetConfigured()) {
    await appendSheetEvent(event);
    return event;
  }
  const events = loadLocalEvents();
  events.push(event);
  persistLocal(events);
  return event;
}

export async function updateEvent(
  id: string,
  patch: EngagementEventPatch
): Promise<EngagementEvent | null> {
  if (isCalendarSheetConfigured()) {
    const all = await listSheetEvents();
    const existing = all.find((e) => e.id === id);
    if (!existing) return null;
    const updated = applyPatch(existing, patch);
    const ok = await updateSheetEvent(updated);
    return ok ? updated : null;
  }

  const events = loadLocalEvents();
  const idx = events.findIndex((e) => e.id === id);
  if (idx === -1) return null;
  const updated = applyPatch(events[idx], patch);
  events[idx] = updated;
  persistLocal(events);
  return updated;
}

export async function deleteEvent(id: string): Promise<boolean> {
  if (isCalendarSheetConfigured()) {
    return deleteSheetEvent(id);
  }
  const events = loadLocalEvents();
  const idx = events.findIndex((e) => e.id === id);
  if (idx === -1) return false;
  events.splice(idx, 1);
  persistLocal(events);
  return true;
}
