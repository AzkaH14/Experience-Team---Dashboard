# Odoo Wiring Instructions — Mohsyn Experience Team Board

**Hand this to the agent doing the work.** It is the build spec for replacing the board's live HubSpot sync with a two-source loader: a frozen HubSpot export for history, Odoo for everything from the cutover onward.

**Companion document:** [`odoo_arc.md`](./odoo_arc.md) explains *what Odoo contains and why its dates lie*. Read it first. This document says *what to build in this repo*. Where the two disagree, **this document wins** — §1 lists the corrections.

**All facts below were read from the live Odoo instance and the live sheet on 20 August 2026.** Re-verify with `scripts/audit-hubspot-filters.mjs` and the queries in §8 before trusting any number after a migration.

---

## 0. The mission in one paragraph

The board currently calls HubSpot live on first page load. HubSpot is dead as an operational system — the business moved to Odoo. Replace the single HubSpot loader with a **union of two immutable-then-live sources**, split at one date constant: everything before the cutover comes from a frozen Google Sheet export of HubSpot, everything on or after comes from Odoo `project.task`. The board's existing types, filters, metrics and UI must keep working unchanged — you are replacing the *data plumbing under* `Ticket[]`, not the board.

**Do not delete the HubSpot code path yet.** Keep it behind a flag until the Odoo path is verified against the acceptance tests in §9.

---

## 1. Corrections to `odoo_arc.md` — verify these before you trust that doc

`odoo_arc.md` is broadly accurate but wrong or incomplete in six places that will cost you a day each if you take them at face value.

| # | `odoo_arc.md` says | Actually verified on 20 Aug 2026 | Why it matters |
|---|---|---|---|
| 1 | `priority` is "a **string**: `"0"` normal, `"2"` high" | **Four values**: `0` Low, `1` Medium, `2` High, `3` Urgent. Live distribution over 220 organic tasks: `0`=91, `1`=107, `2`=21, `3`=1 | Mapping only `2` to urgent silently mislabels every Urgent ticket. See §5 |
| 2 | `partner_city` is a "**stored** related field" | `store=false`. **But it still works** in `read_group`, domain filters and `order` — verified all three. What fails is the dotted form `partner_id.city` → *"Property name 'city' has to be used on a property field"* | Use `partner_city` directly; never `partner_id.city` |
| 3 | Lists `x_studio_customer_name` as a custom field of interest | It is a **100% duplicate of `partner_id`** — 220/220 organic tasks identical | Ignore it. Use `partner_id` |
| 4 | Task counts: 5,431 tasks / 340 organic | **5,439 / 348** and rising daily | The doc is a snapshot. Never hardcode counts |
| 5 | Cutover "intended 14 August", overlap window "8–13 August" | The real switch is **15 August**. Aug 14 is still a parallel day (sheet 30, Odoo 22). See §3 | Cutting at the 14th drops 30 sheet rows in favour of 22 Odoo rows |
| 6 | Silent on `email_from` | **Empty on all 220 organic tasks.** Customer email must come from `partner_id` → `res.partner.email` | `Ticket.email` is null for every Odoo ticket unless you join partners |

Two more that `odoo_arc.md` does not mention at all:

- **Timezone split brain.** Odoo domain filters compare against **naive UTC** strings, but `read_group` date buckets (`create_date:day`, `:month`) are rendered in the **user's timezone** — and the integration user `Tech Team` has `tz = "Asia/Karachi"` (UTC+5). A domain and a bucket therefore disagree about which day a 19:00–23:59 UTC ticket belongs to. **Always aggregate in application code from raw `create_date`, or accept that buckets are PKT.**
- **City spelling.** Odoo has `Faislabad`; the sheet has `Faisalabad`. Normalize or the board shows two cities.

---

## 2. Architecture — what to build

```
                    ┌──────────────────────────────┐
  Google Sheet ────►│ historical-sheet.ts          │  createdate <  CUTOVER
  (frozen HubSpot   │   CSV → Ticket[]             │
   export)          └──────────────┬───────────────┘
                                   │
                                   ├──►  unified Ticket[]  ──► EXISTING FILTERS ──► board
                                   │     (sorted desc)          (unchanged)
  Odoo JSON-RPC ───►┌──────────────┴───────────────┐
  project.task      │ odoo-sync.ts                 │  create_date >= CUTOVER
                    │   tasks → Ticket[]           │
                    └──────────────────────────────┘
```

### Files to create

| File | Responsibility |
|---|---|
| `src/lib/cutover.ts` | **The single `CUTOVER_DATE` constant.** Nothing else may define a boundary date |
| `src/lib/integrations/odoo.ts` | JSON-RPC client: auth, uid cache, `execute_kw`, error extraction, many2one + datetime normalisation |
| `src/lib/integrations/odoo-sync.ts` | `fetchOdooTickets(): Promise<Ticket[]>` — domain, partner join, field mapping |
| `src/lib/integrations/historical-sheet.ts` | `fetchHistoricalTickets(): Promise<Ticket[]>` — CSV fetch + parse + mapping |
| `src/lib/integrations/unified-sync.ts` | `syncAllTickets()` — awaits both, concatenates, sorts, hands off to the existing analytics builder |

### Files to change

| File | Change |
|---|---|
| `src/lib/data-source.ts` | `warmSession()` calls `syncAllTickets()` instead of `syncHubSpotData()`. **Keep every existing filter call** — `filterExcludedTickets`, `filterCancelledTickets`, `normalizeTicketsByRegistry` |
| `src/app/api/sync/hubspot/route.ts` | Rename to `/api/sync/refresh` (keep the old path as an alias so the Sync button keeps working) |
| `.env.example` / `.env.local` | Add the vars in §7 |

### Do not touch

`src/lib/session-metrics.ts`, `src/lib/data-provider.ts`, `src/lib/tickets-query.ts`, `src/lib/analytics-build.ts`, `src/lib/client-registry/**`, and every component. **If you find yourself editing these, your mapping in §5 is wrong.** They consume `Ticket[]` and must not know where it came from.

---

## 3. The cutover — the mechanism you were asked for

### 3.1 What the data says

Sheet rows vs Odoo tasks, per day, August 2026 (both verified live):

```
date          SHEET    ODOO    verdict
2026-08-01       33       0    sheet only
 ... (Aug 1-7)  297       0    sheet only
2026-08-08       21       2    both
2026-08-09       34       0    sheet only
2026-08-10       46      50    both
2026-08-11       28      18    both
2026-08-12       34      22    both
2026-08-13       45      36    both
2026-08-14       31      22    both      <-- still parallel
2026-08-15        1      52    ODOO TAKES OVER
2026-08-16        0      27    odoo only
2026-08-17        3      31    odoo only (3 sheet stragglers)
2026-08-18+       0      88    odoo only
```

Window totals — sheet / Odoo: **Aug 1–7:** 297 / 0 · **Aug 8–13:** 208 / 128 · **Aug 14–17:** 35 / 132 · **Aug 18+:** 0 / 88

Aug 8–14 is a genuine **double-entry period** — ops ran both systems. Customer-level check across Aug 10–17: 79 distinct customers in the sheet, 85 in Odoo, **55 shared**. These are the same tickets entered twice.

### 3.2 The decision

```ts
// src/lib/cutover.ts
/**
 * HubSpot → Odoo boundary. Sheet supplies < CUTOVER, Odoo supplies >= CUTOVER.
 *
 * 15 Aug 2026 is where HubSpot actually stopped: sheet volume collapses
 * 31 → 1 on this day while Odoo jumps 22 → 52. Aug 8-14 is a double-entry
 * window served by the sheet, which is the more complete source there.
 *
 * Splits the 7,630-row sheet 7,626 / 4. Cost of this boundary: those 4
 * straggler rows (Aug 15: 1, Aug 17: 3) are dropped.
 * Verified 20 Aug 2026 — see odoo_instruct.md §3.
 */
export const CUTOVER_DATE = "2026-08-15";
export const CUTOVER_TZ = "Asia/Karachi";
```

Make it overridable with `MOHSYN_CUTOVER_DATE` so it can be re-tuned without a deploy, but **keep the default in code** and never read the env var anywhere except this file.

### 3.3 The boundary rule — exclusive on one side, always

```
sheet:  ticketDate <  CUTOVER   (Asia/Karachi)
odoo:   create_date >= CUTOVER  (converted to UTC for the domain)
```

`2026-08-15 00:00 PKT` = **`2026-08-14 19:00:00` UTC**. That is the literal string in the Odoo domain:

```json
[["project_id","=",2],["create_date",">=","2026-08-14 19:00:00"]]
```

**Compute this conversion once, in `cutover.ts`, and export it.** Hardcoding `2026-08-15 00:00:00` in the domain silently pulls in 5 hours of Odoo tickets that the sheet already covers.

### 3.4 Why this also solves the "all tasks are Done" problem

You do not need to filter on stage to exclude the imported history. Filtering `create_date >= CUTOVER` **automatically excludes**:

- the 4,995-task bulk import (all stamped `2026-07-08 08:22:13`)
- the 95 May–June pilot tasks
- the 150 double-entered tasks from Aug 8–14

Leaving exactly **202 genuine organic tasks** as of 20 Aug 2026, growing ~30/day. The 99%-Done distribution is an artifact of the import and disappears entirely once the date filter is applied. **Never use `stage_id` or `last_activity_date` to separate history from live work** — the date boundary is the only correct mechanism.

---

## 4. Source A — the historical sheet

**Spreadsheet:** `1wTr5c5dc0iWIhgrTfBg5ZPWXYdopwcEyWD2oSkC9yq4` — *"Tickets Data (Hubspot Nov1 - Aug 17)"*
**Tab:** `Tickets Data`, **gid `43693950`** — the full HubSpot export. This is the single source of pre-cutover truth.

```
https://docs.google.com/spreadsheets/d/<ID>/export?format=csv&gid=43693950
```

Verified 20 Aug 2026: HTTP 200, ~9.65 MB, **7,630 data rows**, **266 columns** (188 carry data), `Create date` spanning **2025-11-01 12:52 → 2026-08-17 22:48**.

7,630 sheet rows against 7,629 from the HubSpot API for the same window — a one-row difference explained by the Nov 1 boundary falling at PKT midnight in the export and UTC midnight in the API. **The tab is complete; treat it as immutable history and snapshot it into the repo (§4.4).**

> ⚠️ **An earlier 10-column tab at this same gid held only 7,282 rows.** If a fetch ever returns ~7,282 rows or 10 columns, you have stale content — re-fetch and confirm the column count is 266 before using it.

### 4.1 Traps in this tab

1. **`Ticket ID` appears twice** — column 0 and column 234, identical values. Index columns by *first* occurrence, or a naive header→index map silently reads column 234.
2. **No "associated contact first names" column.** The live HubSpot mapper falls back from `benefactor_name` to `hs_all_associated_contact_firstnames`; that column does not exist here. Of the **1,342 rows with a blank `Benefactor Name`**: 1,140 have `All associated contact emails`, 783 have `Benefactor Email`, and **201 have no customer identifier at all**. Derive the client from the email local-part where possible; the remaining 201 will be dropped by the blocklist anyway (it excludes empty names).
3. **`Priority` is populated on only 1,633 of 7,630 rows** and holds display labels, not HubSpot's raw enum: `Medium` 1,302 · `High` 285 · `Low` 38 · `Urgent` 8 · blank 5,997.
4. **`Create date` is PKT**, format `YYYY-MM-DD HH:mm`. Do not parse as UTC — see §6.

### 4.2 Column mapping

| Sheet column | → `Ticket` field | Notes |
|---|---|---|
| `Ticket ID` (col 0) | `id` | 7,630 · HubSpot numeric id as string |
| `Ticket name` | `name` | 7,630 |
| `Ticket description` | `description` | 7,534 · run through `stripEmptyHubSpotFormFields()` |
| `Ticket Category` | `categoryFull` | 7,560 · 70 blanks → `"Unspecified"` |
| `Ticket Sub Category` | `subCategory` | 7,518 · blank → `""` |
| `Create date` | `created`, `month` | 7,630 · PKT |
| `Close date` | `closed` | 7,626 · blank → `null` |
| `Benefactor Name` | `client` | 6,288 · via `formatHubSpotBenefactorLabel()`; fall back per trap 2 |
| `Benefactor Email` → `All associated contact emails` | `email` | 7,065 / 7,423 · first `;`-separated value; null unless it contains `@` |
| `Serving City` | `city` | 7,519 · 111 blanks → `"Other"` |
| `Priority` | `priority` | 1,633 · `High`\|`Urgent` → `"urgent"`, else `"normal"` |
| `Special Requests / Notes`, `Any Other Requirement/Notes` | `hubspotFieldNotes` | 30 / 63 · same >20-char rule as `mapHubSpotTicketToDashboard` |
| `Claimable Engagement Hours` | *(see §4.3)* | 6,888 parsed · 3,219 non-zero · 7,493.4 hours total |
| `Ticket status` | *(see below)* | 7,630 · `Closed` 7,245 · `Cancelled` 381 · `Pending- Experience` 4 |

**`Ticket status` is a capability the old loader never had.** 381 historical tickets are `Cancelled`. **Resolved 20 Aug 2026: drop them entirely.** Unlike `filterCancelledTickets` (which drops *cancelled clients* at runtime), this is a *ticket-status* exclusion — apply it in `scripts/rebuild-historical.mjs` at freeze time (§4.4), so these 381 rows never enter `historical-tickets.json` and never appear in ticket lists, search, client history, or totals/KPIs. This shifts every historical KPI that previously included them — that is the intended effect, not a bug to catch in review.

Everything else in the 266 columns is HubSpot pipeline telemetry (`Date entered "Pending- Karachi (Support Pipeline)"` and 100-odd similar). Ignore it — but note `Doctor Name` (173), `Type of Session` (9) and `Session Frequency` (9) survive if the clinical views ever need them.

### 4.3 `Claimable Engagement Hours` — resolved: drop it

The sheet carries this on 6,888 rows (3,219 non-zero, 7,493.4 hours total). The board's `Ticket` type has no field for it. Odoo's nearest analogue is `effective_hours`, populated on only **90 of 220** organic tasks (`allocated_hours` is `0` on all of them).

**Resolved 20 Aug 2026: drop the column.** Do not add `claimableHours` to `Ticket`. Do not map `Claimable Engagement Hours` from the sheet or `effective_hours` from Odoo into anything the loaders produce. This also removes the risk called out in the prior draft of this section — silently defaulting missing hours to 0 and understating Odoo-era totals against a well-populated historical series — since the field no longer exists to default incorrectly.

### 4.4 Freeze it

This tab is finished history — it will never gain a row. Fetching 9.65 MB of CSV on every cold start to parse 7,630 rows is waste, and it makes the board's history hostage to a Google Sheet's sharing settings.

**Run the sheet→`Ticket[]` mapping once, commit the result as `src/data/historical-tickets.json`, and import it directly.** Keep the CSV loader as a documented regeneration script (`scripts/rebuild-historical.mjs`), not a runtime dependency. This also retires the stale `src/data/tickets.json`, which is a mid-July snapshot of *unfiltered* HubSpot data and should be deleted once the new file lands.

---

## 5. Source B — Odoo

### 5.1 Scope

```json
[["project_id","=",2],["create_date",">=","<CUTOVER_UTC>"]]
```

`project_id = 2` is **Field Service** — verified: `2:Field Service | 1:Internal | 3:Medical Team | 4:Recurring Activities`. Never query `helpdesk.ticket` (279 rows, not the ticket model).

Do **not** exclude stages here. `odoo_arc.md` §4.4 says production excludes `Approval` from ticket-mix reporting and `Cancelled` from utilization — those are *reporting* rules that belong in the metric layer, not the loader. The loader returns everything; the board already has `filterCancelledTickets`.

### 5.2 Field mapping — Odoo `project.task` → `Ticket`

| `Ticket` field | Odoo source | Transform |
|---|---|---|
| `id` | `id` | **`` `odoo-${id}` ``** — prefix is mandatory, Odoo ids (71843) and HubSpot ids (33778612547) share a namespace otherwise |
| `ticketNumber` | `id` | `` `MOH-${String(id).slice(-5)}` `` — matches the existing HubSpot convention |
| `client` | `partner_id[1]` | Display name. Already clean — do **not** run `formatHubSpotBenefactorLabel()` |
| `email` | `res.partner.email` | **Requires a second query** — see §5.3. `email_from` on the task is empty |
| `city` | `partner_city` | Normalize `Faislabad` → `Faisalabad`. Falsy → `"Other"` |
| `category` | `category_id[1]` | First token: `catFull.split(/[\s/]/)[0]` — mirror `mapHubSpotTicketToDashboard` exactly |
| `categoryFull` | `category_id[1]` | `false` → `"Unspecified"` |
| `subCategory` | `subcategory_id[1]` | `false` → `""` |
| `name` | `name` | Convention: `Service (Detail) - Customer - CITY` |
| `description` | `description` | **HTML** — strip tags *and* the `data-last-history-steps` attribute noise |
| `created` | `create_date` | Append `Z`, then format — §6 |
| `closed` | `date_end` | Set on 174/220. Falsy → `null` |
| `month` | `create_date` | §6 |
| `priority` | `priority` | `"2"`\|`"3"` → `"urgent"`; `"0"`\|`"1"` → `"normal"` |
| `insightNotes` | `mail.message` | Optional — §5.4 |

### 5.3 The partner join (mandatory for `email`)

`search_read` returns `partner_id` as `[id, "Display Name"]` — no email. Batch it:

```ts
const partnerIds = [...new Set(tasks.map(t => m2oId(t.partner_id)).filter(Boolean))];
const partners = await kw("res.partner", "search_read",
  [[["id", "in", partnerIds]]], { fields: ["name", "email", "city"], limit: 2000 });
const emailById = new Map(partners.map(p => [p.id, p.email || null]));
```

**One query, not one per ticket.** Verified: 88 distinct partners across 220 organic tasks, **88/88 have an email**.

### 5.4 Insight notes (optional, defer to phase 2)

`mail.message` where `model = "project.task"` and `res_id in [...]` carries per-task discussion. **Most of it is system noise** — sampling 198 tasks returned 400 messages across only 70 tasks, dominated by:

```
"You have been assigned to a new task: ..."
"Your task '...' has been moved to stage: Done"
"Sent an attachment"
```

If you wire this, filter `message_type in ["comment","email"]`, drop `author_id` = the automation user, strip HTML, and discard bodies under ~20 chars — the same shape as the existing `rankClinicalNotes` logic in `hubspot-ticket-notes-sync.ts`. **Ship the board without notes first.**

### 5.5 Client registry linkage — an upgrade worth taking

The board matches tickets to the sacred registry by **fuzzy name** (`matchRegistryRecord`), which currently drops 110 tickets across 24 names. Odoo gives you a **stable `partner_id`**, and `res.partner` already carries the segmentation the registry duplicates:

- Tag `Benefactor` (id **7**) — **145 partners**, matching the sacred registry's 145
- State tags, exactly one per partner, none missing: **Active 122 · Churned 13 · Paused 8 · Gratis 2**
- Full tag list: `1:Active · 2:Gratis · 3:Paused · 4:Churned · 5:FSO · 6:Internal Employee · 7:Benefactor · 8:Beneficiary`

Odoo's 13 `Churned` vs the registry's 6 `cancelled` **do not agree** — reconcile before trusting either as the live-book denominator.

**Recommendation:** add optional `partnerId?: number` to `Ticket`, populate it on the Odoo side, and prefer it over name matching when present. Keep name matching as the fallback for historical rows. Do this *after* the board is working.

---

## 6. Date formatting — get this exactly right or every chart breaks

`analytics-build.ts` groups by the **`month` string**, and `tickets-query.ts` sorts on `created`. Both sources must produce byte-identical formats to the existing HubSpot mapper, or the cutover shows up as a fake gap in every time series.

```ts
// created — must equal formatDisplayDate() in hubspot-sync.ts
new Date(iso).toLocaleDateString("en-GB",
  { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Karachi" })
// -> "01 Nov 2025"

// month — must equal formatMonth()
new Date(iso).toLocaleDateString("en-GB",
  { month: "short", year: "numeric", timeZone: "Asia/Karachi" })
// -> "Nov 2025"
```

Feeding each source correctly:

- **Odoo** returns `"2026-08-19 07:48:34"` — naive UTC, no zone marker. **Append `"Z"` before `new Date()`** or JS parses it as local time and shifts every ticket by your machine's offset.
- **Sheet** returns `"2026-08-17 22:48"` — already **PKT**. Parse as `Asia/Karachi`, *not* as UTC. Getting this wrong moves late-evening tickets to the next day and misfiles the ones on the cutover boundary.

**Extract the two formatters into a shared module** that all three mappers import. Do not copy-paste them.

---

## 7. Environment

```bash
# Odoo (verified working 20 Aug 2026 — uid 2, user "Tech Team", tz Asia/Karachi)
ODOO_URL=https://mohsyn.odoo.com
ODOO_DB=prodoerp-mohsyn-prod-26872800
ODOO_USERNAME=Admin Account
ODOO_API_KEY=<key>

# Historical HubSpot export
HISTORICAL_SHEET_ID=1wTr5c5dc0iWIhgrTfBg5ZPWXYdopwcEyWD2oSkC9yq4
HISTORICAL_SHEET_GID=43693950

# Optional override; default lives in src/lib/cutover.ts
# MOHSYN_CUTOVER_DATE=2026-08-15
```

`ODOO_USERNAME` really is `Admin Account` — a login with a space, not a typo.

> ⚠️ **This key is a full-rights admin account.** `odoo_arc.md` §5.9 calls the read-only posture "a code convention, not a permission boundary" — that is still true and still a real risk. Before this ships, have someone create a dedicated Odoo user with read access to `project.task`, `res.partner`, `res.partner.category`, `service.category` and `mail.message`, and swap the key. Until then, **the loader must only ever call `search_read`, `search_count`, `read_group` and `fields_get`.** No writes, ever.
>
> **Odoo Online requires the *Custom* plan for external API access.** A downgrade silently kills the board.

---

## 8. Query cookbook

### 8.1 Auth

```json
{"jsonrpc":"2.0","method":"call","params":{
  "service":"common","method":"authenticate",
  "args":["<db>","Admin Account","<key>",{}]},"id":1}
```

Returns bare integer uid (**2** on this instance) or `false`. **Not a session token** — the key is re-sent on every call. Cache the uid in module memory keyed `url|db|username`; clear only on an access error.

### 8.2 The board's main fetch

```json
["project.task","search_read",
 [[["project_id","=",2],["create_date",">=","2026-08-14 19:00:00"]]],
 {"fields":["name","create_date","date_end","stage_id","priority","partner_id",
            "partner_city","category_id","subcategory_id","description","effective_hours"],
  "limit":20000,"order":"create_date desc"}]
```

### 8.3 Partner join

```json
["res.partner","search_read",[[["id","in",[/* ids */]]]],
 {"fields":["name","email","city","category_id"],"limit":2000}]
```

### 8.4 Live customer book

```json
["res.partner","search_read",[[["category_id","in",[7]]]],
 {"fields":["name","city","email","category_id"],"limit":500}]
```

Returns **145**. Resolve tag ids against `res.partner.category`; exclude `Churned` (4) from live denominators.

### 8.5 Response quirks — all three corrupt silently

| Odoo returns | Trap | Fix |
|---|---|---|
| `[id, "Display Name"]` | Tuple, not object | `m2oId = v => Array.isArray(v) ? v[0] : null` / `m2oName` |
| `false` for **any** empty field | Not `null` — strings, dates, relations alike | Normalize at the edge |
| `"2026-08-19 07:48:34"` | Naive UTC | Append `Z` |
| **HTTP 200 on error** | `res.ok` means nothing | Check `body.error` first — message at `body.error.data.message`, traceback at `.debug` |

### 8.6 Caching

Copy the existing pattern in `data-source.ts` — module-level snapshot + TTL, in-flight promise dedupe, explicit bypass for the Sync button. **Never serve a stale snapshot after a failed refresh**; surface the error instead. Odoo Online is slow and rate-limits.

Fetch both sources **in parallel** (`Promise.all`) — the sheet is a 1.3 MB static CSV and should never wait on Odoo.

---

## 9. Acceptance tests

Run these before declaring done. Numbers are live as of 20 Aug 2026; Odoo-side counts grow ~30/day, so treat them as floors.

| # | Check | Expected |
|---|---|---|
| 1 | Sheet loader row count | **7,630** (266 columns; a result near 7,282 or 10 columns means stale tab content) |
| 2 | Sheet loader date range | `2025-11-01` → `2026-08-17` |
| 2b | Sheet rows on the historical side of the cutover | **7,626** (4 stragglers dropped) |
| 3 | Odoo loader count, `create_date >= 2026-08-14 19:00 UTC` | **≥ 202** (verified exactly 202; `>= 2026-08-15 00:00` would give 198 — the 4-ticket difference is the PKT/UTC gap, and getting 198 means you skipped the conversion in §3.3) |
| 4 | Odoo loader returns **zero** of the 4,995 tasks dated `2026-07-08` | proves the import batch is excluded |
| 5 | Unified count before filters | **≥ 7,828** (7,626 sheet + 202 Odoo) |
| 6 | Unified count after existing filters | **~7,150** — blocklist ≈ −543, registry ≈ −110 |
| 6b | `description` non-null on historical tickets | ~7,534 of 7,630 |
| 6c | Historical tickets with `priority = "urgent"` | **293** (`High` 285 + `Urgent` 8) |
| 7 | `month` values form an unbroken series | `Nov 2025 … Aug 2026`, no gap or duplicate at the boundary |
| 8 | No ticket id collisions | every Odoo id starts `odoo-` |
| 9 | Aug 2026 total | sheet contributes Aug 1–14 only; Odoo contributes Aug 15+ |
| 10 | `email` non-null on Odoo tickets | ~100% (88/88 partners carry an email) |
| 11 | Urgent tickets exist post-cutover | ~22 of 220 (`priority` `2` or `3`) |
| 12 | Cities normalized | no `Faislabad`; `Faisalabad` only |
| 13 | Board loads with Odoo unreachable | sheet-only degradation, visible error, **no silent stale data** |

Re-run `npx tsx scripts/audit-hubspot-filters.mjs` to confirm filter attrition has not moved.

---

## 10. Blocking questions — get answers before going live

1. **Should the 381 historical `Cancelled` tickets count?** The board has never filtered cancelled *tickets* (only cancelled *clients*). Including them keeps continuity with every published historical number; excluding them changes each one. Default is to include. *(§4.2)*
2. **Is `Claimable Engagement Hours` a board requirement?** The sheet has it on 6,888 rows (7,493.4 hours); Odoo's `effective_hours` covers only 90/220 tasks. Accept the coverage drop, or does ops need to start filling it? *(§4.3)*
3. **Odoo says 13 `Churned` benefactors; the sacred registry says 6 `cancelled`.** Which is authoritative, and should the registry now be *derived* from Odoo tags rather than maintained in a sheet? *(§5.5)*
4. **Do the 4 straggler sheet rows (Aug 15 ×1, Aug 17 ×3) matter?** The recommended cutover drops them. *(§3.2)*
5. **What identifies the 201 rows with no benefactor name, no benefactor email, and no associated contact email?** They cannot be attributed to a client and will be dropped. *(§4.1)*
6. **Who owns the category mapping?** The sheet has 17 categories, Odoo has 32 roots. Sheet-only: `QA Complaints` (40 tickets), `Engagement Visit` (6). Odoo also has **`Engagement Call` duplicated three times** (ids 193, 276, 277 — only 193 has children) and both `Errand Services` (183) and `Errand Services/Non-emergency services` (12). Unmapped values vanish from grouped reports silently. *(§11)*
7. **Historical priority is only 21% populated** (1,633 of 7,630). Every other pre-cutover ticket becomes `normal`, so urgent-ticket trends across the boundary are not comparable. Acceptable? *(§4.1)*

**Resolved since the first draft:** the 348-row gap. The 10-column tab that held 7,282 rows has been replaced by the full 266-column export at the same gid, which carries all 7,630 rows and matches the HubSpot API to within one boundary row.
---

## 11. Category reconciliation

Sheet categories (17, with volumes from the 7,630-row tab) against Odoo roots (32). Same-name pairs map cleanly:

```
Errand Services/Non-emergency services  3530  -> 12
Medical Errands (non-emergency)         1314  -> 13
Healthcare Services                      860  -> 174
Psychologist Call                        503  -> 179
Domestic Services                        309  -> 14
Experience                               282  -> 17
Onboarding                               233  -> 20
Engagement Call                          134  -> 193   (NOT 276/277)
Travel Services                          124  -> 15
Emergency Services                        75  -> 11
Internal Information Request              50  -> 18
Complaints                                49  -> 202
QA Complaints                             40  -> ???   (unmapped)
Customer Complaints                       28  -> 16
Offboarding                               23  -> 19
Engagement Visit                           6  -> ???   (unmapped)
(blank)                                   70  -> "Unspecified"
```

**Unmapped — decide explicitly:**

- `QA Complaints` (40) — no Odoo root. Fold into `Complaints` (202)?
- `Engagement Visit` (6) — no Odoo root. Fold into `Engagement Call` (193)? Or `City Owner Visit` (251)?

**Odoo roots with no sheet equivalent** — these will appear as brand-new categories the moment ops uses them: `City Owner Visit`, `Driver Arrangment` *(sic)*, `Equipment Repairing and Replacement`, `Finance- Internal Information`, `Financial Services`, `Funeral Arrangment`, `Gift / Flower Delivery Assistance`, `Health Emergency`, `Hospitalization Support`, `log`, `Market Information & Inquiry- In Person`, `Market Information & Inquiry- Online`, `Non finance- Internal Information`, `Post-emergency monitoring`, `Supervisory Services`.

Only 10 roots are actually used by organic tasks so far: `Errand Services/Non-emergency services` 111, `Medical Errands` 45, `Experience` 25, `Healthcare Services` 20, `Domestic Services` 10, `Engagement Call` 3, `Travel Services` 2, `Offboarding` 2, `Internal Information Request` 1, `Onboarding` 1.

**Put the mapping in one exported table**, not scattered conditionals, and log unmapped values loudly rather than dropping them.

Sub-category note from `odoo_arc.md` §4.2 that still holds: Odoo **does not validate** that `subcategory_id` belongs to `category_id`, and sub-category names repeat across parents. **Key aggregates on `` `${categoryId}:${subId}` ``, never on the name.**

---

## 12. Build order

1. `cutover.ts` — constant + UTC conversion + unit test on the boundary
2. `historical-sheet.ts` — sheet → `Ticket[]`; assert acceptance tests 1, 2, 2b, 6b, 6c. **Then freeze it to `src/data/historical-tickets.json` per §4.4** and point the loader at the JSON
3. `odoo.ts` — client; assert auth returns uid 2
4. `odoo-sync.ts` — tasks → `Ticket[]`; assert tests 3–4, 10–12
5. `unified-sync.ts` — union; assert tests 5–9
6. Swap `data-source.ts` behind `MOHSYN_DATA_SOURCE=unified|hubspot`; verify the board renders identically for the historical period
7. Delete the HubSpot live path once test 13 passes
8. *Then* — and only then — the partner-id registry upgrade (§5.5) and Odoo insight notes (§5.4)

**Do not start step 6 until steps 1–5 have passing assertions.** The board's metric layer is dense and will happily compute plausible-looking nonsense from a subtly wrong `Ticket[]`.
