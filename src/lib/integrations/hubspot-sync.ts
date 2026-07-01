import "server-only";
import { writeFileSync } from "fs";
import { join } from "path";
import type { AnalyticsData } from "../analytics-data";
import { isExcludedHubSpotContact } from "../client-registry/hubspot-blocklist";
import { getSacredRegistry } from "../client-registry/store";
import {
  canonicalizeHubSpotClientName,
  formatHubSpotBenefactorLabel,
  matchRegistryRecord,
} from "../client-registry/name-match";
import type { Ticket } from "../types/ticket";
import {
  attachInsightNotesToTickets,
  isHubSpotTicketNotesConfigured,
  syncTicketInsightNotes,
} from "./hubspot-ticket-notes-sync";
import { UNDERUTILISING_INACTIVE_DAYS } from "../engagement/constants";
import { setTicketInsightNotesCache } from "../ticket-insight-notes";
import { stripEmptyHubSpotFormFields } from "../hubspot-description";

const HUBSPOT_API = "https://api.hubapi.com";
const TICKETS_JSON_PATH = join(process.cwd(), "src/data/tickets.json");

export const TICKET_PROPERTIES = [
  "subject",
  "content",
  "ticket_category",
  "ticket_sub_category",
  "serving_city",
  "benefactor_name",
  "benefactor_email",
  "hs_all_associated_contact_firstnames",
  "hs_all_associated_contact_emails",
  "createdate",
  "closed_date",
  "hs_ticket_priority",
  "hs_pipeline_stage",
  "special_requests__notes",
  "any_other_requirementnotes",
  "doctor_name",
  "type_of_session",
  "session_frequency",
] as const;

const CATEGORY_COLUMNS = [
  "Errand Services/Non-emergency services",
  "Medical Errands (non-emergency)",
  "Healthcare Services",
  "Psychologist Call",
  "Experience",
  "Domestic Services",
  "Onboarding",
  "Travel Services",
  "Internal Information Request",
  "Emergency Services",
  "Customer Complaints",
  "Offboarding",
  "Unspecified",
] as const;

interface HubSpotTicketRow {
  id: string;
  properties: Record<string, string | null>;
}

function getToken(): string | undefined {
  return process.env.HUBSPOT_ACCESS_TOKEN?.trim() || undefined;
}

/** Default: tickets created on or after 1 Nov 2025 (HubSpot `createdate` filter). */
const DEFAULT_SYNC_SINCE = "2025-11-01";

function parseSyncSinceMs(): number {
  const raw = process.env.HUBSPOT_SYNC_SINCE?.trim() || DEFAULT_SYNC_SINCE;

  // YYYY-MM-DD → start of day UTC (HubSpot createdate is epoch ms)
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const [y, m, d] = raw.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  }

  const parsed = Date.parse(raw);
  if (!Number.isNaN(parsed)) return parsed;

  // Legacy fallback: rolling window in days
  const days = parseInt(process.env.HUBSPOT_SYNC_DAYS ?? "90", 10) || 90;
  return Date.now() - days * 24 * 60 * 60 * 1000;
}

function syncPeriodLabel(sinceMs: number): string {
  const start = new Date(sinceMs).toLocaleDateString("en-GB", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  return `${start} – live (HubSpot)`;
}

function formatDisplayDate(iso: string): string {
  if (!iso) return "";
  try {
    const dt = new Date(iso);
    return dt.toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      timeZone: "Asia/Karachi",
    });
  } catch {
    return iso;
  }
}

function formatMonth(iso: string): string {
  if (!iso) return "";
  try {
    const dt = new Date(iso);
    return dt.toLocaleDateString("en-GB", {
      month: "short",
      year: "numeric",
      timeZone: "Asia/Karachi",
    });
  } catch {
    return "";
  }
}

function normalizeClientName(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

export function mapHubSpotTicketToDashboard(row: HubSpotTicketRow): Ticket {
  const p = row.properties;
  const id = row.id;
  const created = p.createdate ?? "";
  const closed = p.closed_date ?? "";
  const catFull = p.ticket_category ?? "";
  const catShort = catFull ? catFull.split(/[\s/]/)[0] : "";

  let email = p.benefactor_email ?? p.hs_all_associated_contact_emails ?? "";
  if (email.includes(";")) email = email.split(";")[0].trim();

  const clientRaw =
    p.benefactor_name ??
    p.hs_all_associated_contact_firstnames ??
  "";
  const client = formatHubSpotBenefactorLabel(clientRaw);

  const priority = (p.hs_ticket_priority ?? "normal").toLowerCase();

  const hubspotFieldNotes = [
    p.special_requests__notes,
    p.any_other_requirementnotes,
  ]
    .map((value) => stripEmptyHubSpotFormFields(value ?? "").trim())
    .filter((value) => value.length > 20);

  return {
    id,
    ticketNumber: `MOH-${id.slice(-5)}`,
    client,
    email: email && email.includes("@") ? email : null,
    city: p.serving_city ?? "Other",
    category: catShort,
    categoryFull: catFull || "Unspecified",
    subCategory: p.ticket_sub_category ?? "",
    name: p.subject ?? "",
    description: stripEmptyHubSpotFormFields(p.content ?? ""),
    hubspotFieldNotes: hubspotFieldNotes.length ? hubspotFieldNotes : undefined,
    created: formatDisplayDate(created),
    closed: formatDisplayDate(closed),
    month: formatMonth(created),
    priority: priority === "urgent" || priority === "high" ? "urgent" : "normal",
  };
}

const FETCH_TIMEOUT_MS = 60_000;
const PAGE_DELAY_MS = 150;

async function hubspotSearch<T>(
  path: string,
  body: Record<string, unknown>
): Promise<T> {
  const token = getToken();
  if (!token) throw new Error("HUBSPOT_ACCESS_TOKEN not configured");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(`${HUBSPOT_API}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: controller.signal,
    });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      throw new Error("HubSpot request timed out");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`HubSpot API ${res.status}: ${text.slice(0, 200)}`);
  }

  return res.json() as Promise<T>;
}

export async function fetchAllHubSpotTickets(): Promise<Ticket[]> {
  const since = parseSyncSinceMs();
  const all: Ticket[] = [];
  let after: string | undefined;

  do {
    const body: Record<string, unknown> = {
      filterGroups: [
        {
          filters: [
            {
              propertyName: "createdate",
              operator: "GTE",
              value: String(since),
            },
          ],
        },
      ],
      properties: [...TICKET_PROPERTIES],
      limit: 100,
      sorts: [{ propertyName: "createdate", direction: "DESCENDING" }],
    };
    if (after) body.after = after;

    const page = await hubspotSearch<{
      results: HubSpotTicketRow[];
      paging?: { next?: { after: string } };
    }>("/crm/v3/objects/tickets/search", body);

    for (const row of page.results ?? []) {
      all.push(mapHubSpotTicketToDashboard(row));
    }
    after = page.paging?.next?.after;
    if (after && PAGE_DELAY_MS > 0) {
      await new Promise((r) => setTimeout(r, PAGE_DELAY_MS));
    }
  } while (after);

  return all;
}

function topServicesString(subs: Map<string, number>, limit = 3): string {
  return [...subs.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, count]) => `${name} (${count})`)
    .join("; ");
}

export function buildAnalyticsFromTickets(tickets: Ticket[]): AnalyticsData {
  const total = tickets.length;
  const monthCounts = new Map<string, number>();
  const cityCounts = new Map<string, number>();
  const catCounts = new Map<string, { tickets: number; clients: Set<string> }>();
  const subCounts = new Map<string, number>();

  type ClientAcc = {
    city: string;
    email: string | null;
    tickets: number;
    cats: Record<string, number>;
    subs: Map<string, number>;
  };
  const clientMap = new Map<string, ClientAcc>();

  for (const t of tickets) {
    if (t.month) monthCounts.set(t.month, (monthCounts.get(t.month) ?? 0) + 1);

    const city = t.city || "Other";
    cityCounts.set(city, (cityCounts.get(city) ?? 0) + 1);

    const cat = t.categoryFull || "Unspecified";
    if (!catCounts.has(cat)) catCounts.set(cat, { tickets: 0, clients: new Set() });
    const ce = catCounts.get(cat)!;
    ce.tickets += 1;
    ce.clients.add(t.client);

    if (t.subCategory) {
      subCounts.set(t.subCategory, (subCounts.get(t.subCategory) ?? 0) + 1);
    }

    const key = t.client || "Unknown";
    if (!clientMap.has(key)) {
      clientMap.set(key, {
        city,
        email: t.email,
        tickets: 0,
        cats: {},
        subs: new Map(),
      });
    }
    const c = clientMap.get(key)!;
    c.tickets += 1;
    if (t.email) c.email = t.email;
    if (city && city !== "Other") c.city = city;
    c.cats[cat] = (c.cats[cat] ?? 0) + 1;
    if (t.subCategory) c.subs.set(t.subCategory, (c.subs.get(t.subCategory) ?? 0) + 1);
  }

  const monthly = [...monthCounts.entries()]
    .sort((a, b) => new Date(a[0]).getTime() - new Date(b[0]).getTime())
    .map(([month, count]) => ({ month, tickets: count }));

  const cities = [...cityCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([city, count]) => ({
      city,
      tickets: count,
      pct: total > 0 ? Math.round((count / total) * 10000) / 100 : 0,
    }));

  const categories = [...catCounts.entries()]
    .sort((a, b) => b[1].tickets - a[1].tickets)
    .map(([category, v]) => ({
      category,
      tickets: v.tickets,
      pct: total > 0 ? Math.round((v.tickets / total) * 10000) / 100 : 0,
      clients: v.clients.size,
    }));

  const distinctSubServices = subCounts.size;
  const serviceCategories = catCounts.size;

  const clients = [...clientMap.entries()]
    .map(([client, v]) => ({
      client,
      city: v.city,
      tickets: v.tickets,
      email: v.email,
    }))
    .sort((a, b) => b.tickets - a.tickets);

  const topClients = clients.slice(0, 20).map((c) => {
    const acc = clientMap.get(c.client)!;
    return {
      ...c,
      topServices: topServicesString(acc.subs) || "—",
    };
  });

  const topSubServices = [...subCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([subService, count]) => ({ subService, tickets: count }));

  const totals = clients.map((c) => c.tickets).sort((a, b) => b - a);
  const sum = totals.reduce((a, b) => a + b, 0) || 1;
  let run = 0;
  const pareto = totals.map((tickets, i) => {
    run += tickets;
    return {
      rank: i + 1,
      cumulativePct: Math.round((run / sum) * 10000) / 100,
      tickets,
    };
  });

  const vals = monthly.map((m) => m.tickets);
  const meanV = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  const stdV =
    vals.length > 1
      ? Math.sqrt(vals.reduce((a, v) => a + (v - meanV) ** 2, 0) / vals.length)
      : 0;

  const sims: number[] = [];
  for (let i = 0; i < 500; i++) {
    const draws = vals.map((v) => v + (Math.random() - 0.5) * stdV * 2);
    sims.push(Math.round(draws.reduce((a, b) => a + b, 0) / (draws.length || 1)));
  }
  sims.sort((a, b) => a - b);
  const n = sims.length || 1;

  let slope = 0;
  if (vals.length >= 2) {
    const xMean = (vals.length - 1) / 2;
    const yMean = meanV;
    let num = 0;
    let den = 0;
    vals.forEach((y, x) => {
      num += (x - xMean) * (y - yMean);
      den += (x - xMean) ** 2;
    });
    slope = den ? num / den : 0;
  }
  const intercept = meanV - slope * ((vals.length - 1) / 2);
  const jun2026 = Math.max(0, Math.round(intercept + slope * vals.length));

  const cityMonth: Record<string, Record<string, number>> = {};
  for (const t of tickets) {
    if (!t.month) continue;
    if (!cityMonth[t.month]) cityMonth[t.month] = {};
    const c = t.city || "Other";
    cityMonth[t.month][c] = (cityMonth[t.month][c] ?? 0) + 1;
  }

  const sinceMs = parseSyncSinceMs();
  const periodLabel = syncPeriodLabel(sinceMs);

  const errandPct = categories.find((c) => c.category.includes("Errand"))?.pct ?? 0;
  const top10Share =
    totals.length >= 10
      ? Math.round((totals.slice(0, 10).reduce((a, b) => a + b, 0) / sum) * 1000) / 10
      : 0;

  return {
    period: periodLabel,
    source: "HubSpot CRM API (live sync)",
    kpis: {
      totalTickets: total,
      uniqueClients: clients.length,
      serviceCategories,
      distinctSubServices,
    },
    monthly,
    cities,
    categories,
    topClients,
    topSubServices,
    pareto,
    forecast: {
      jun2026,
      slopePerMonth: Math.round(slope * 10) / 10,
      historical: monthly,
    },
    cityMonth,
    monteCarlo: {
      simulations: 500,
      mean: Math.round(meanV * 10) / 10,
      std: Math.round(stdV * 10) / 10,
      p10: sims[Math.floor(0.1 * n)] ?? 0,
      p50: sims[Math.floor(0.5 * n)] ?? 0,
      p90: sims[Math.floor(0.9 * n)] ?? 0,
    },
    insights: [
      `Live sync: ${total.toLocaleString()} tickets across ${clients.length} clients (${periodLabel}).`,
      `Errand / non-emergency services: ${errandPct}% of volume.`,
      cities[0]
        ? `Top city: ${cities[0].city} (${cities[0].pct}% of tickets).`
        : "No city breakdown available.",
      topClients[0]
        ? `Top client: ${topClients[0].client} (${topClients[0].tickets} tickets).`
        : "",
      `Top 10 clients: ${top10Share}% of total volume.`,
      monthly.length >= 2
        ? `Latest month ${monthly[monthly.length - 1].month}: ${monthly[monthly.length - 1].tickets} tickets.`
        : "",
    ].filter(Boolean),
    recommendations: [
      `Staff to P90 forecast (~${sims[Math.floor(0.9 * n)]} tickets/month) while targeting median (~${sims[Math.floor(0.5 * n)]}).`,
      `Proactive engagement for top 10 clients (${top10Share}% concentration).`,
      `Review underutilising clients (no ticket in ${UNDERUTILISING_INACTIVE_DAYS}+ days) in Engagement Hub.`,
      `Enforce ticket_category on create — reduces Unspecified/QA volume.`,
    ],
    clients,
  };
}

export function normalizeTicketsByRegistry(tickets: Ticket[]): Ticket[] {
  const registry = getSacredRegistry();
  return tickets.map((t) => {
    const canonical = canonicalizeHubSpotClientName(t.client, registry);
    return canonical === t.client ? t : { ...t, client: canonical };
  });
}

function filterTicketsByRegistry(tickets: Ticket[]): Ticket[] {
  const strict = process.env.CLIENT_REGISTRY_FILTER !== "false";
  const registry = getSacredRegistry();
  const normalized = normalizeTicketsByRegistry(tickets);

  if (!strict) return normalized;

  return normalized.filter((t) => {
    if (isExcludedHubSpotContact(t.client)) return false;
    return matchRegistryRecord(t.client, registry) !== null;
  });
}

export async function syncHubSpotData(): Promise<{
  tickets: Ticket[];
  analytics: AnalyticsData;
}> {
  const raw = await fetchAllHubSpotTickets();
  let tickets = filterTicketsByRegistry(raw);

  if (isHubSpotTicketNotesConfigured()) {
    try {
      const { byTicketId, summary } = await syncTicketInsightNotes(tickets);
      setTicketInsightNotesCache(byTicketId);
      tickets = attachInsightNotesToTickets(tickets, byTicketId);
      console.info(
        `HubSpot ticket notes: ${summary.ticketsWithNotes} tickets, ${summary.totalNotes} insight notes (${JSON.stringify(summary.bySource ?? {})})`
      );
    } catch (e) {
      console.warn("HubSpot ticket notes sync failed:", e);
    }
  }

  const analytics = buildAnalyticsFromTickets(tickets);
  try {
    writeFileSync(TICKETS_JSON_PATH, JSON.stringify(tickets, null, 0));
  } catch (e) {
    console.warn("Could not persist tickets.json:", e);
  }
  return { tickets, analytics };
}

export function isHubSpotConfigured(): boolean {
  return Boolean(getToken());
}
