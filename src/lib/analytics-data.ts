import "server-only";
import analyticsJson from "@/data/analytics.json";
import { getLiveAnalytics } from "./data-source";
import {
  filterAnalyticsData,
  isExcludedHubSpotContact,
} from "./client-registry/hubspot-blocklist";
import { filterCancelledAnalyticsClients } from "./client-registry/filter-cancelled-analytics";

export interface AnalyticsClient {
  client: string;
  city: string;
  tickets: number;
  email: string | null;
}

export interface AnalyticsTopClient {
  client: string;
  city: string;
  tickets: number;
  topServices: string;
}

export interface AnalyticsData {
  period: string;
  source: string;
  /** ISO timestamp when analytics.json was exported from tickets (Vercel bundle) */
  exportedAt?: string | null;
  kpis: {
    totalTickets: number;
    uniqueClients: number;
    serviceCategories: number;
    distinctSubServices: number;
  };
  monthly: { month: string; tickets: number }[];
  cities: { city: string; tickets: number; pct: number }[];
  categories: { category: string; tickets: number; pct: number; clients: number }[];
  topClients: AnalyticsTopClient[];
  topSubServices: { subService: string; tickets: number }[];
  pareto: { rank: number; cumulativePct: number; tickets: number }[];
  forecast: {
    jun2026: number;
    slopePerMonth: number;
    historical: { month: string; tickets: number }[];
  };
  cityMonth: Record<string, Record<string, number>>;
  insights: string[];
  recommendations: string[];
  clients: AnalyticsClient[];
  monteCarlo: {
    simulations: number;
    mean: number;
    std: number;
    p10: number;
    p50: number;
    p90: number;
  };
}

export const analyticsData = analyticsJson as AnalyticsData;

export function getAnalyticsData(): AnalyticsData {
  return filterCancelledAnalyticsClients(filterAnalyticsData(getLiveAnalytics()));
}

export { isExcludedHubSpotContact };
