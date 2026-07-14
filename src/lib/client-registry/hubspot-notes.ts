import "server-only";
import { readFileSync } from "fs";
import { join } from "path";
import type { HubSpotNotesRecord } from "../types/client-registry";
import { allRegistryIdVariants } from "./registry-id-aliases";

const NOTES_PATH = join(process.cwd(), "src/data/hubspot-notes.json");

interface HubSpotNotesFile {
  syncedAt?: string | null;
  summary?: Record<string, number>;
  clients: HubSpotNotesRecord[];
}

let runtimeMap: Map<string, HubSpotNotesRecord> | null = null;
let runtimeSyncedAt: string | null = null;

function readNotesFile(): HubSpotNotesFile {
  try {
    return JSON.parse(readFileSync(NOTES_PATH, "utf-8")) as HubSpotNotesFile;
  } catch {
    return { clients: [] };
  }
}

function loadFromDisk(): Map<string, HubSpotNotesRecord> {
  const file = readNotesFile();
  return new Map(file.clients.map((c) => [c.id, c]));
}

export function setHubSpotNotesCache(records: HubSpotNotesRecord[]): void {
  runtimeMap = new Map(records.map((c) => [c.id, c]));
  runtimeSyncedAt = new Date().toISOString();
}

export function getHubSpotNotesMap(): Map<string, HubSpotNotesRecord> {
  if (runtimeMap) return runtimeMap;
  return loadFromDisk();
}

export function getHubSpotNotesForClient(id: string): HubSpotNotesRecord | undefined {
  const map = getHubSpotNotesMap();
  for (const variant of allRegistryIdVariants(id)) {
    const hit = map.get(variant);
    if (hit) return hit;
  }
  return undefined;
}

export function getHubSpotNotesMeta() {
  const file = readNotesFile();
  return {
    syncedAt: runtimeSyncedAt ?? file.syncedAt ?? null,
    summary: file.summary ?? {},
  };
}

export function getHubSpotNotesVersion(): string {
  return getHubSpotNotesMeta().syncedAt ?? "0";
}
