import type { Metadata } from "next";
import { AppSidebar } from "@/components/dashboard/app-sidebar";
import { AutoHubSpotSync } from "@/components/dashboard/auto-hubspot-sync";
import { getAnalyticsData } from "@/lib/analytics-data";
import {
  ensureCachedSession,
  getDataSyncMeta,
} from "@/lib/data-source";
import "./globals.css";

export const metadata: Metadata = {
  title: "Mohsyn Dashboard",
  description: "Client utilization, QoL, engagement, and operations",
};

export const dynamic = "force-dynamic";

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  ensureCachedSession();
  const syncMeta = getDataSyncMeta();
  const { period } = getAnalyticsData();

  return (
    <html lang="en">
      <body>
        <AutoHubSpotSync />
        <div className="flex min-h-screen">
          <AppSidebar
            period={period}
            syncSource={syncMeta.source}
            lastSyncedAt={syncMeta.lastSyncedAt}
          />
          <main className="min-w-0 flex-1 overflow-auto p-6">{children}</main>
        </div>
      </body>
    </html>
  );
}
