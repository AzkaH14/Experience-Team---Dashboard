"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

const DAY_MS = 24 * 60 * 60 * 1000;
const STORAGE_KEY = "mohsyn.hubspot.lastAutoSyncAt";

/**
 * Background HubSpot sync at most once per 24 hours while the app is open.
 * Complements daily Vercel Cron.
 */
export function AutoHubSpotSync({
  intervalMs = DAY_MS,
}: {
  intervalMs?: number;
}) {
  const router = useRouter();
  const inFlight = useRef(false);

  useEffect(() => {
    const due = () => {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        const last = raw ? Number(raw) : 0;
        if (!Number.isFinite(last) || last <= 0) return true;
        return Date.now() - last >= intervalMs;
      } catch {
        return true;
      }
    };

    const markDone = () => {
      try {
        window.localStorage.setItem(STORAGE_KEY, String(Date.now()));
      } catch {
        // ignore
      }
    };

    const run = async () => {
      if (document.visibilityState !== "visible") return;
      if (inFlight.current) return;
      if (!due()) return;
      inFlight.current = true;
      try {
        const res = await fetch("/api/sync/hubspot", { method: "POST" });
        if (res.ok) {
          markDone();
          router.refresh();
        }
      } catch {
        // silent — manual Sync still available
      } finally {
        inFlight.current = false;
      }
    };

    // Check shortly after load; then hourly whether 24h has elapsed
    const initial = window.setTimeout(run, 60_000);
    const id = window.setInterval(run, 60 * 60 * 1000);

    return () => {
      window.clearTimeout(initial);
      window.clearInterval(id);
    };
  }, [intervalMs, router]);

  return null;
}
