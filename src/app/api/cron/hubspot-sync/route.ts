import { NextRequest, NextResponse } from "next/server";
import { warmSession } from "@/lib/data-source";
import { getDashboardLiveSnapshot } from "@/lib/data-provider";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Scheduled HubSpot sync (Vercel Cron every ~10 minutes).
 * Auth: Authorization: Bearer $CRON_SECRET  OR  Vercel Cron header.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  const auth = request.headers.get("authorization");
  const isVercelCron = Boolean(request.headers.get("x-vercel-cron"));
  const authorized =
    isVercelCron ||
    (Boolean(secret) && auth === `Bearer ${secret}`) ||
    (!secret && process.env.NODE_ENV !== "production");

  if (!authorized) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const meta = await warmSession({ force: true, syncSheet: false });
  return NextResponse.json({
    ok: !meta.error,
    sync: meta,
    dashboard: getDashboardLiveSnapshot(),
  });
}

export async function POST(request: NextRequest) {
  return GET(request);
}
