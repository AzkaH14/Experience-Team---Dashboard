import analyticsJson from "@/data/analytics.json";
import type { AnalyticsData } from "./analytics-data";
import { isBundledHubSpotAnalytics } from "./analytics-build";

/**
 * Sidebar/layout sync meta without loading tickets.json (5MB+).
 * Full ticket warm happens on pages that call ensureSession / warmSession.
 */
export function getSidebarBootstrap() {
  const globalStore = globalThis as typeof globalThis & {
    __mohsynStore?: {
      cache: {
        analytics: AnalyticsData;
        syncedAt: number;
        tickets: unknown[];
      } | null;
      syncPromise: Promise<void> | null;
      lastError: string | null;
    };
  };

  const store = globalStore.__mohsynStore;
  const live = Boolean(store?.cache);
  const staticAnalytics = analyticsJson as AnalyticsData;
  const bundledHubSpot = !live && isBundledHubSpotAnalytics(staticAnalytics);
  const analytics = live ? store!.cache!.analytics : staticAnalytics;

  return {
    period: analytics.period,
    syncSource: (live || bundledHubSpot ? "hubspot" : "static") as
      | "hubspot"
      | "static",
    lastSyncedAt: live
      ? new Date(store!.cache!.syncedAt).toISOString()
      : bundledHubSpot
        ? staticAnalytics.exportedAt ?? null
        : null,
  };
}
