import { AppHeader } from "@/components/dashboard/app-header";
import { EngagementHub } from "@/components/dashboard/engagement-hub";
import { getEngagementClientsPage } from "@/lib/engagement/client-suggestions";
import { refreshUnderutilisingSheetCache } from "@/lib/engagement/underutilising-sheet";
import { isUnderutilisingSheetConfigured } from "@/lib/integrations/google-sheets";
import { ensureSession } from "@/lib/ensure-session";

export const dynamic = "force-dynamic";

export default async function EngagementPage() {
  await ensureSession();
  if (isUnderutilisingSheetConfigured()) {
    const refresh = refreshUnderutilisingSheetCache().catch((e) => {
      console.warn("Underutilising sheet refresh failed:", e);
    });
    if (!process.env.VERCEL) await refresh;
  }
  const initial = getEngagementClientsPage("underutilising", "all", 1);

  return (
    <>
      <AppHeader
        title="Engagement Hub"
        description="Segmented client outreach with AI-powered suggestions and learning"
      />
      <EngagementHub initial={initial} />
    </>
  );
}
