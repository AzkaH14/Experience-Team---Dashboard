import "server-only";
import { readFileSync } from "fs";
import { join } from "path";
import type { HubSpotBirthdayRecord } from "../types/client-registry";

const BIRTHDAYS_PATH = join(process.cwd(), "src/data/hubspot-birthdays.json");

interface HubSpotBirthdaysFile {
  syncedAt?: string;
  summary?: Record<string, number>;
  clients: HubSpotBirthdayRecord[];
}

let runtimeMap: Map<string, HubSpotBirthdayRecord> | null = null;
let runtimeSyncedAt: string | null = null;

function readBirthdaysFile(): HubSpotBirthdaysFile {
  try {
    return JSON.parse(readFileSync(BIRTHDAYS_PATH, "utf-8")) as HubSpotBirthdaysFile;
  } catch {
    return { clients: [] };
  }
}

function loadFromDisk(): Map<string, HubSpotBirthdayRecord> {
  const file = readBirthdaysFile();
  return new Map(file.clients.map((c) => [c.id, c]));
}

export function setHubSpotBirthdayCache(records: HubSpotBirthdayRecord[]): void {
  runtimeMap = new Map(records.map((c) => [c.id, c]));
  runtimeSyncedAt = new Date().toISOString();
}

export function getHubSpotBirthdayMap(): Map<string, HubSpotBirthdayRecord> {
  if (runtimeMap) return runtimeMap;
  return loadFromDisk();
}

export function getHubSpotBirthdayForClient(id: string): HubSpotBirthdayRecord | undefined {
  return getHubSpotBirthdayMap().get(id);
}

export function getHubSpotBirthdaysMeta() {
  const file = readBirthdaysFile();
  return {
    syncedAt: runtimeSyncedAt ?? file.syncedAt ?? null,
    summary: file.summary ?? {},
  };
}

/** Bust merged profile cache when HubSpot birthday data changes */
export function getHubSpotBirthdaysVersion(): string {
  return getHubSpotBirthdaysMeta().syncedAt ?? "0";
}
