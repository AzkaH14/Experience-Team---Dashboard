"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

/** Default 8 minutes — keeps HubSpot data warm while someone has the dashboard open */
const DEFAULT_INTERVAL_MS = 8 * 60 * 1000;

/**
 * Background HubSpot sync while the tab is visible.
 * Complements Vercel Cron; also helps locally.
 */
export function AutoHubSpotSync({
  intervalMs = DEFAULT_INTERVAL_MS,
}: {
  intervalMs?: number;
}) {
  const router = useRouter();
  const inFlight = useRef(false);

  useEffect(() => {
    const run = async () => {
      if (document.visibilityState !== "visible") return;
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        const res = await fetch("/api/sync/hubspot", { method: "POST" });
        if (res.ok) {
          // Refresh server components so other pages pick up the warm cache on this instance
          router.refresh();
        }
      } catch {
        // silent — manual Sync still available
      } finally {
        inFlight.current = false;
      }
    };

    // First auto-sync shortly after load (skip if user just landed — give UI time)
    const initial = window.setTimeout(run, 45_000);
    const id = window.setInterval(run, intervalMs);

    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      window.clearTimeout(initial);
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [intervalMs, router]);

  return null;
}
