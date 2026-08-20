import "server-only";
import analyticsJson from "@/data/analytics.json";
import ticketsJson from "@/data/tickets.json";
import type { AnalyticsData } from "./analytics-data";
import { getRegistryVersion } from "./client-registry/store";
import { isBundledHubSpotAnalytics, buildAnalyticsFromTickets } from "./analytics-build";
import {
  isHubSpotConfigured,
  syncHubSpotData,
} from "./integrations/hubspot-sync";
import { syncAllTickets } from "./integrations/unified-sync";
import {
  isHubSpotBirthdaysConfigured,
  syncHubSpotBirthdays,
} from "./integrations/hubspot-birthdays-sync";
import {
  isHubSpotNotesConfigured,
  syncHubSpotNotes,
} from "./integrations/hubspot-notes-sync";
import { setHubSpotBirthdayCache } from "./client-registry/hubspot-birthdays";
import { setHubSpotNotesCache } from "./client-registry/hubspot-notes";
import { syncSacredRegistryFromSheet } from "./client-registry/sheet-sync";
import { filterExcludedTickets, filterAnalyticsData } from "./client-registry/hubspot-blocklist";
import {
  filterCancelledAnalyticsClients,
  filterCancelledTickets,
  invalidateCancelledFilterCaches,
} from "./client-registry/filter-cancelled-analytics";
import { normalizeTicketsByRegistry } from "./integrations/hubspot-sync";
import { isGoogleSheetsConfigured } from "./integrations/google-sheets";
import {
  clearSessionDerived,
  getSessionDerived,
  rebuildSessionMetrics,
} from "./session-metrics";
import { invalidateFamilyReportCache } from "./reports/report-cache";
import { invalidateReportTicketIndex } from "./reports/ticket-index";
import { invalidateDashboardSnapshotCache } from "./data-provider";
import { invalidateMergedClientProfilesCache } from "./client-registry/merge";
import { invalidateReconcileCache } from "./client-registry/reconcile";
import { invalidateTicketIndex } from "./tickets-data";
import { invalidateTicketsQueryCache } from "./tickets-query";
import { invalidateLastActivityCache } from "./engagement/last-activity";
import {
  invalidateUnderutilisingSheetCache,
  refreshUnderutilisingSheetCache,
} from "./engagement/underutilising-sheet";
import { isUnderutilisingSheetConfigured } from "./integrations/google-sheets";
import { mergeInsightNotesOntoTickets } from "./ticket-insight-notes";
import type { Ticket } from "./types/ticket";

export interface DataSyncMeta {
  source: "hubspot" | "static";
  lastSyncedAt: string | null;
  ticketCount: number;
  clientCount: number;
  syncing: boolean;
  error: string | null;
}

export interface WarmSessionOptions {
  /** Re-fetch all tickets from HubSpot (Sync button / explicit refresh) */
  force?: boolean;
  /** Pull sacred registry from Google Sheet (slow — default off unless force) */
  syncSheet?: boolean;
}

interface CacheState {
  tickets: Ticket[];
  analytics: AnalyticsData;
  syncedAt: number;
  registryVersion: string;
}

interface MohsynStore {
  cache: CacheState | null;
  syncPromise: Promise<void> | null;
  lastError: string | null;
}

/** Persist across Next.js dev HMR so tab navigation stays fast after first sync */
const globalStore = globalThis as typeof globalThis & {
  __mohsynStore?: MohsynStore;
};

if (!globalStore.__mohsynStore) {
  globalStore.__mohsynStore = {
    cache: null,
    syncPromise: null,
    lastError: null,
  };
}

const store = globalStore.__mohsynStore;

const staticTickets = ticketsJson as Ticket[];
const staticAnalytics = analyticsJson as AnalyticsData;

/** On Vercel, skip merging 5k+ ticket insight notes into every request (reports load notes separately). */
/** Ticket-notes merge is opt-in — keep default off for faster page loads. */
function shouldMergeTicketInsightNotes(): boolean {
  return process.env.MOHSYN_MERGE_TICKET_NOTES === "true";
}

let mergedTicketsCache: { source: Ticket[]; merged: Ticket[] } | null = null;

function invalidateMergedTicketsCache(): void {
  mergedTicketsCache = null;
}

/**
 * MOHSYN_DATA_SOURCE=unified serves Odoo + the frozen historical sheet
 * instead of live HubSpot. Default is "hubspot" — flip only after the
 * acceptance tests in odoo_instruct.md §9 pass. Read only here.
 */
function useUnifiedSource(): boolean {
  return process.env.MOHSYN_DATA_SOURCE?.trim() === "unified";
}

/** Unified mode has no external "is it configured" gate — the historical
 * sheet is a bundled file and Odoo degrades to empty when unconfigured. */
function isSourceConfigured(): boolean {
  return useUnifiedSource() ? true : isHubSpotConfigured();
}

function hasLiveCache(): boolean {
  return Boolean(store.cache && isSourceConfigured());
}

function cachedTickets(): Ticket[] {
  const raw = store.cache ? store.cache.tickets : staticTickets;
  const filtered = filterCancelledTickets(filterExcludedTickets(raw));
  if (mergedTicketsCache?.source === filtered) {
    return mergedTicketsCache.merged;
  }

  let merged = normalizeTicketsByRegistry(filtered);
  if (shouldMergeTicketInsightNotes()) {
    merged = mergeInsightNotesOntoTickets(merged);
  }

  mergedTicketsCache = { source: filtered, merged };
  return merged;
}

function cachedAnalytics(): AnalyticsData {
  const raw = store.cache ? store.cache.analytics : staticAnalytics;
  return filterCancelledAnalyticsClients(filterAnalyticsData(raw));
}

function getStaticFallback(): CacheState {
  return {
    tickets: staticTickets,
    analytics: staticAnalytics,
    syncedAt: 0,
    registryVersion: getRegistryVersion(),
  };
}

function ensureDerived(state: CacheState): void {
  if (!getSessionDerived()) {
    invalidateTicketIndex();
    invalidateTicketsQueryCache();
    const tickets = normalizeTicketsByRegistry(
      filterCancelledTickets(filterExcludedTickets(state.tickets))
    );
    rebuildSessionMetrics(
      filterCancelledAnalyticsClients(filterAnalyticsData(state.analytics)),
      tickets
    );
  }
}

export function getDataSyncMeta(): DataSyncMeta {
  const live = hasLiveCache();
  const bundledHubSpot = !live && isBundledHubSpotAnalytics(staticAnalytics);

  return {
    source: live || bundledHubSpot ? "hubspot" : "static",
    lastSyncedAt: live
      ? new Date(store.cache!.syncedAt).toISOString()
      : bundledHubSpot
        ? staticAnalytics.exportedAt ?? null
        : null,
    ticketCount: live
      ? store.cache!.tickets.length
      : bundledHubSpot
        ? staticTickets.length
        : staticAnalytics.kpis.totalTickets,
    clientCount: live
      ? store.cache!.analytics.kpis.uniqueClients
      : staticAnalytics.kpis.uniqueClients,
    syncing: store.syncPromise !== null,
    error: store.lastError,
  };
}

/**
 * Warm the session: HubSpot fetch runs ONCE until manual force refresh.
 * Tab navigation reuses in-memory cache + precomputed metrics (fast).
 */
export async function warmSession(
  options: WarmSessionOptions = {}
): Promise<DataSyncMeta> {
  const force = options.force ?? false;

  // Serverless: avoid HubSpot pulls on every page render.
  // If a recent force-sync (manual / cron / auto) warmed this instance, reuse it.
  if (process.env.VERCEL && !force) {
    const FRESH_MS = Number(process.env.HUBSPOT_CACHE_FRESH_MS ?? 12 * 60 * 1000);
    if (
      store.cache &&
      Date.now() - store.cache.syncedAt < FRESH_MS &&
      store.cache.registryVersion === getRegistryVersion()
    ) {
      ensureDerived(store.cache);
      return getDataSyncMeta();
    }
    const state = getStaticFallback();
    ensureDerived(state);
    return getDataSyncMeta();
  }

  if (!isSourceConfigured()) {
    const state = getStaticFallback();
    ensureDerived(state);
    return getDataSyncMeta();
  }

  const registryVersion = getRegistryVersion();
  const cacheStale =
    store.cache !== null && store.cache.registryVersion !== registryVersion;
  const needsFetch = force || !store.cache || cacheStale;

  if (!needsFetch) {
    ensureDerived(store.cache!);
    return getDataSyncMeta();
  }

  // Never block UI/report routes while a background sync is already running.
  if (store.syncPromise) {
    if (store.cache) {
      ensureDerived(store.cache);
      return getDataSyncMeta();
    }
    const state = getStaticFallback();
    ensureDerived(state);
    return getDataSyncMeta();
  }

  store.syncPromise = (async () => {
    try {
      const syncSheet =
        options.syncSheet ??
        (force && process.env.SACRED_SHEET_ON_WARM?.trim() !== "false");

      if (syncSheet && isGoogleSheetsConfigured()) {
        const sheetResult = await syncSacredRegistryFromSheet({
          // Pull new HubSpot benefactors into the live registry (default on)
          autoAddHubSpot:
            process.env.SACRED_AUTO_ADD_HUBSPOT?.trim() !== "false",
        });
        if (!sheetResult.ok) {
          console.warn("Sacred sheet sync:", sheetResult.error);
        }
      }

      const { tickets, analytics } = useUnifiedSource()
        ? await (async () => {
            const unifiedTickets = await syncAllTickets();
            return {
              tickets: unifiedTickets,
              analytics: {
                ...buildAnalyticsFromTickets(unifiedTickets),
                exportedAt: new Date().toISOString(),
              },
            };
          })()
        : await syncHubSpotData();
      if (isUnderutilisingSheetConfigured()) {
        try {
          await refreshUnderutilisingSheetCache();
        } catch (e) {
          console.warn("Underutilising sheet fetch failed:", e);
        }
      }
      if (isHubSpotBirthdaysConfigured()) {
        try {
          const { records, summary } = await syncHubSpotBirthdays();
          setHubSpotBirthdayCache(records);
          console.info(
            `HubSpot birthdays: ${summary.withBeneficiaryBirthday} beneficiary, ${summary.withBenefactorBirthday} benefactor`
          );
        } catch (e) {
          console.warn("HubSpot birthday sync failed:", e);
        }
      }
      if (isHubSpotNotesConfigured()) {
        try {
          const { records, summary } = await syncHubSpotNotes();
          setHubSpotNotesCache(records);
          console.info(
            `HubSpot notes: ${summary.withNotes} families, ${summary.totalNotes} notes`
          );
        } catch (e) {
          console.warn("HubSpot notes sync failed:", e);
        }
      }
      store.cache = {
        tickets,
        analytics,
        syncedAt: Date.now(),
        registryVersion: getRegistryVersion(),
      };
      store.lastError = null;
      clearSessionDerived();
      invalidateCancelledFilterCaches();
      invalidateMergedTicketsCache();
      invalidateMergedClientProfilesCache();
      invalidateReconcileCache();
      invalidateDashboardSnapshotCache();
      invalidateTicketIndex();
      invalidateReportTicketIndex();
      invalidateFamilyReportCache();
      invalidateTicketsQueryCache();
      invalidateLastActivityCache();
      invalidateUnderutilisingSheetCache();
      rebuildSessionMetrics(
        filterCancelledAnalyticsClients(filterAnalyticsData(analytics)),
        filterCancelledTickets(filterExcludedTickets(tickets))
      );
    } catch (e) {
      store.lastError = e instanceof Error ? e.message : "HubSpot sync failed";
      if (!store.cache) {
        const state = getStaticFallback();
        ensureDerived(state);
      }
    } finally {
      store.syncPromise = null;
    }
  })();

  if (force) {
    await store.syncPromise;
    return getDataSyncMeta();
  }

  const state = store.cache ?? getStaticFallback();
  ensureDerived(state);
  return getDataSyncMeta();
}

/** @deprecated Use warmSession */
export async function ensureHubSpotSync(
  options: WarmSessionOptions & { allowFetch?: boolean } = {}
): Promise<DataSyncMeta> {
  if (options.allowFetch === false && !store.cache) {
    const state = getStaticFallback();
    ensureDerived(state);
    return getDataSyncMeta();
  }
  return warmSession({ force: options.force });
}

export function getLiveTickets(): Ticket[] {
  return cachedTickets();
}

/** Use in-memory/static tickets only — never triggers HubSpot fetch */
export function ensureCachedSession(): DataSyncMeta {
  if (store.cache) {
    ensureDerived(store.cache);
  } else {
    ensureDerived(getStaticFallback());
  }
  return getDataSyncMeta();
}

export function getLiveAnalytics(): AnalyticsData {
  return cachedAnalytics();
}
