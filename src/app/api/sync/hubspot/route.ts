import { NextResponse } from "next/server";
import { warmSession } from "@/lib/data-source";
import { getDashboardLiveSnapshot } from "@/lib/data-provider";
import { getTicketInsightNotesMeta } from "@/lib/ticket-insight-notes";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Manual sacred sheet + HubSpot re-sync */
export async function POST() {
  const meta = await warmSession({ force: true, syncSheet: true });
  return NextResponse.json({
    ok: !meta.error,
    sync: meta,
    ticketNotes: getTicketInsightNotesMeta(),
    dashboard: getDashboardLiveSnapshot(),
  });
}
