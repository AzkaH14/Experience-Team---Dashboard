import "server-only";

/**
 * Odoo JSON-RPC client. One URL, one HTTP method — every operation is a POST
 * to {ODOO_URL}/jsonrpc with a different body. See odoo_arc.md §5.
 */

type OdooScalar = string | number | boolean | null;
export type OdooDomainCondition = [string, string, OdooScalar | OdooScalar[]];
export type OdooDomain = Array<OdooDomainCondition | "&" | "|" | "!">;

/** Odoo returns many2one fields as [id, "Display Name"], or `false` when empty. */
export type Many2One = [number, string] | false;

interface OdooCreds {
  url: string;
  db: string;
  username: string;
  apiKey: string;
}

function getCreds(): OdooCreds | null {
  const url = process.env.ODOO_URL?.trim();
  const db = process.env.ODOO_DB?.trim();
  const username = process.env.ODOO_USERNAME?.trim();
  const apiKey = process.env.ODOO_API_KEY?.trim();
  if (!url || !db || !username || !apiKey) return null;
  return { url: url.replace(/\/+$/, ""), db, username, apiKey };
}

export function isOdooConfigured(): boolean {
  return getCreds() !== null;
}

/** uid is not a session token — Odoo issues no expiry, so cache it in process memory. */
const uidCache = new Map<string, number>();

function uidCacheKey(creds: OdooCreds): string {
  return `${creds.url}|${creds.db}|${creds.username}`;
}

const FETCH_TIMEOUT_MS = 60_000;
let rpcId = 0;

interface OdooRpcError {
  message?: string;
  data?: { message?: string; debug?: string };
}

async function rpcCall<T>(
  url: string,
  service: string,
  method: string,
  args: unknown[]
): Promise<T> {
  const body = {
    jsonrpc: "2.0",
    method: "call",
    params: { service, method, args },
    id: ++rpcId,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(`${url}/jsonrpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: controller.signal,
    });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      throw new Error("Odoo request timed out");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }

  // Odoo returns HTTP 200 even for application-level failures — check the body.
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Odoo HTTP ${res.status}: ${text.slice(0, 200)}`);
  }

  const json = (await res.json()) as { result?: T; error?: OdooRpcError };
  if (json.error) {
    const message =
      json.error.data?.message || json.error.message || "Odoo RPC error";
    throw new Error(message);
  }

  return json.result as T;
}

async function authenticate(creds: OdooCreds): Promise<number> {
  const key = uidCacheKey(creds);
  const cached = uidCache.get(key);
  if (cached) return cached;

  const uid = await rpcCall<number | false>(creds.url, "common", "authenticate", [
    creds.db,
    creds.username,
    creds.apiKey,
    {},
  ]);

  if (!uid) {
    throw new Error(
      "Odoo authentication failed — check ODOO_USERNAME/ODOO_API_KEY"
    );
  }

  uidCache.set(key, uid);
  return uid;
}

function isAccessError(message: string): boolean {
  return /access|session|expired|denied/i.test(message);
}

/**
 * Any method on any model, reached through execute_kw — the one-to-one
 * mapping onto models.execute_kw(db, uid, key, model, method, args, kwargs).
 */
export async function executeKw<T>(
  model: string,
  method: string,
  args: unknown[],
  kwargs: Record<string, unknown> = {}
): Promise<T> {
  const creds = getCreds();
  if (!creds) {
    throw new Error(
      "Odoo is not configured (ODOO_URL/ODOO_DB/ODOO_USERNAME/ODOO_API_KEY)"
    );
  }

  let uid = await authenticate(creds);

  try {
    return await rpcCall<T>(creds.url, "object", "execute_kw", [
      creds.db,
      uid,
      creds.apiKey,
      model,
      method,
      args,
      kwargs,
    ]);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (!isAccessError(message)) throw e;

    // Clear and retry once — covers the case where the cached uid went stale.
    uidCache.delete(uidCacheKey(creds));
    uid = await authenticate(creds);
    return rpcCall<T>(creds.url, "object", "execute_kw", [
      creds.db,
      uid,
      creds.apiKey,
      model,
      method,
      args,
      kwargs,
    ]);
  }
}

export function searchRead<T>(
  model: string,
  domain: OdooDomain,
  options: { fields?: string[]; limit?: number; order?: string } = {}
): Promise<T[]> {
  return executeKw<T[]>(model, "search_read", [domain], { ...options });
}

/** Push aggregation into Odoo — never fetch rows and count them in application code. */
export function readGroup<T>(
  model: string,
  domain: OdooDomain,
  groupBy: string[],
  aggFields: string[] = ["id"]
): Promise<T[]> {
  return executeKw<T[]>(model, "read_group", [domain, aggFields, groupBy], {
    lazy: false,
  });
}

export function m2oId(value: Many2One | undefined | null): number | null {
  return Array.isArray(value) ? value[0] : null;
}

export function m2oName(value: Many2One | undefined | null): string | null {
  return Array.isArray(value) ? value[1] : null;
}

/**
 * Odoo datetimes are naive UTC with no zone marker (e.g. "2026-08-19 07:48:34").
 * JS parses that as local time unless we append Z first.
 */
export function parseOdooDatetime(
  value: string | false | null | undefined
): Date | null {
  if (!value) return null;
  const iso = `${value.replace(" ", "T")}Z`;
  const dt = new Date(iso);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

/** Bare integer uid for a manual connectivity check (see odoo_instruct.md §12 step 3). */
export async function authenticateOdoo(): Promise<number> {
  const creds = getCreds();
  if (!creds) throw new Error("Odoo is not configured");
  return authenticate(creds);
}
