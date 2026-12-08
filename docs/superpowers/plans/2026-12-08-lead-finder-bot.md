# Lead Finder Bot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A standalone script that finds FL/GA trade businesses via Google Places and their own websites, plus an optional Sellbird CSV import, and sends them to the portal's existing `POST /api/leads/intake`.

**Architecture:** A pipeline of small pure modules (discover, enrich, filter, map, send) under `portal/bot/lead-finder/`, wired by one CLI. Network calls take an injectable `fetch` so tests never hit the internet. The portal itself is not changed.

**Tech Stack:** TypeScript on Node >=22, run with `tsx` (already a devDependency); Vitest; native `fetch`; no new dependencies (CSV parsed by a small in-repo function).

**Spec:** `docs/superpowers/specs/2026-12-08-lead-finder-bot-design.md`

## Global Constraints

- Branch: work on `claude/keen-darwin-pkyjvp`, already based on the tip of `origin/claude/wizardly-euler-r5nznu`. Open a **draft** PR; never merge without the user saying "merge it".
- Intake requires `email` and a 10-digit US `phone`; `state` must be `FL` or `GA`; batches are at most `MAX_BATCH = 100`; auth is `Authorization: Bearer $LEADS_INTAKE_TOKEN`.
- A lead is dropped only for no email or no phone. A website is optional but preferred (enriched and sent first).
- Never guess or fabricate an email; only addresses found on the business's own site (or marked deliverable in a Sellbird export).
- `sourceTag` is `lead-finder:<trade>-<state>` (lowercase), or `lead-finder:sellbird-<trade>-<state>` for the CSV import.
- `externalId` is the Google place ID (`places:<id>`), or `sellbird:<domain-or-phone>` for CSV rows.
- Secrets (`GOOGLE_PLACES_API_KEY`, `LEADS_INTAKE_TOKEN`, Twilio vars) come from env only and are never logged.
- Crawling honours robots.txt, one request at a time per host, 8s timeout, at most 3 pages per site (home, contact, about).
- Do not use any Sellbird cold-email/sending feature and do not copy Sellbird code (AGPL).
- Before pushing run `npx tsc --noEmit` and the full `npx vitest run` (needs local Postgres and `TEST_DATABASE_URL`).

## Review Focus

- Email on a page is `info@example.com` inside an image filename or `you@yourdomain.com` placeholder: must not be picked.
- Several emails found: a same-domain address beats a gmail/yahoo one; `noreply@` is never chosen.
- Phone given as `+1 (904) 555-0100` or `904.555.0100`: normalises to the 10-digit key; `555-0100` alone or a non-US number is dropped.
- Website serves a 403/timeout/non-HTML or robots.txt disallows `/`: the business is treated as having no email from the site, not as a crash.
- Same place ID returned by two city searches: sent once per run.
- Intake returns 401 or 5xx: the run stops with a clear error and a non-zero exit, and a batch is not reported as sent.

## File Structure

All under `portal/bot/lead-finder/` unless noted; tests under `portal/tests/bot/`.

- `types.ts`: `Prospect`, `IntakeLead`, `SendSummary`.
- `filter.ts`: `toIntakeLead`, the drop rules and the lead mapping.
- `extract.ts`: pure HTML parsing (emails, contact name).
- `enrich.ts`: polite website fetching built on `extract.ts`.
- `places.ts`: Google Places discovery.
- `phoneType.ts`: optional Twilio Lookup.
- `send.ts`: batch POST to the intake.
- `sellbird.ts`: CSV parse and row mapping.
- `cli.ts`: argument parsing and wiring.
- `README.md`, `portal/package.json` script, `.github/workflows/lead-finder.yml`.

Pure helpers `phoneKey`, `cleanEmail`, `cleanWebsite`, `normalizeState` are imported by relative path from `portal/src/leads/domain.ts` (**my call**, to stay DRY with the portal's own rules; Task 1 confirms the file has no runtime Prisma import).

---

### Task 1: Types, filter and lead mapping

**Files:**
- Create: `portal/bot/lead-finder/types.ts`, `portal/bot/lead-finder/filter.ts`
- Test: `portal/tests/bot/filter.test.ts`

**Interfaces:**
- Produces:
  - `type Prospect = { externalId: string; companyName: string; contactName?: string; phone?: string; email?: string; website?: string; state: string; trade: string; phoneType?: string }`
  - `type IntakeLead = { externalId: string; companyName: string; contactName?: string; email: string; phone: string; phoneType?: string; website?: string; state: string; trade: string; sourceTag: string }`
  - `toIntakeLead(p: Prospect, sourceTag: string): { lead: IntakeLead } | { drop: string }`

- [ ] **Step 1: Confirm `src/leads/domain.ts` imports Prisma only as a type** (`grep -n "^import" src/leads/domain.ts`); if it has a runtime import, copy the four helpers into `bot/lead-finder/util.ts` instead and say so in the commit message.
- [ ] **Step 2: Write failing tests** in `filter.test.ts`:
  - `drops with reason "no email"` for a prospect without email.
  - `drops with reason "no phone"` for phone `"555-0100"` and for a missing phone.
  - `keeps a prospect with no website` (result has `lead`, `website` undefined).
  - `normalises +1 (904) 555-0100 to 9045550100`, lowercases the email, and passes `sourceTag` through.
  - `contactName falls back to companyName`.
- [ ] **Step 3: Run** `npx vitest run tests/bot/filter.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 4: Implement `toIntakeLead`** using `phoneKey`, `cleanEmail`, `cleanWebsite`; drop reasons are exactly `"no email"` and `"no phone"`.
- [ ] **Step 5: Run the test.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(lead-finder): prospect filter and intake mapping`.

### Task 2: Email and contact-name extraction

**Files:**
- Create: `portal/bot/lead-finder/extract.ts`
- Test: `portal/tests/bot/extract.test.ts`

**Interfaces:**
- Produces: `extractEmails(html: string, siteHost: string): string[]` (best first, de-duplicated, lowercase) and `extractContactName(html: string): string | undefined`.

- [ ] **Step 1: Write failing tests**:
  - finds `mailto:` and plain-text emails.
  - ignores `logo@2x.png`, `you@yourdomain.com`, `name@example.com`, `noreply@`/`no-reply@`/`donotreply@`.
  - decodes `&#64;`/`[at]`-style `info [at] site.com` is **not** supported (assert it returns `[]`; keeps scope small).
  - ranks `owner@acmeroofing.com` above `acmeroofing@gmail.com` when `siteHost` is `acmeroofing.com`.
  - `extractContactName` returns `"Jane Smith"` for `Owner: Jane Smith` or `Contact Jane Smith` and `undefined` when nothing is labelled.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** with regexes; rank same-domain first, then others, drop addresses ending in an image/asset extension.
- [ ] **Step 4: Run to confirm pass.**
- [ ] **Step 5: Commit** `feat(lead-finder): email and contact extraction`.

### Task 3: Polite website enrichment

**Files:**
- Create: `portal/bot/lead-finder/enrich.ts`
- Test: `portal/tests/bot/enrich.test.ts`

**Interfaces:**
- Consumes: `extractEmails`, `extractContactName`.
- Produces: `enrichSite(website: string, fetchFn?: typeof fetch): Promise<{ email?: string; contactName?: string }>`

- [ ] **Step 1: Write failing tests** with a fake `fetchFn`:
  - fetches robots.txt first; with `Disallow: /` it fetches no page and returns `{}`.
  - tries `/`, `/contact`, `/about` (max 3 requests) and stops at the first page that yields an email.
  - a 403, a thrown timeout, and a non-`text/html` response each return `{}` without throwing.
  - sends a `User-Agent` of `BookClarityLeadFinder/1.0`.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** with `AbortSignal.timeout(8000)`; requests are sequential.
- [ ] **Step 4: Run to confirm pass.**
- [ ] **Step 5: Commit** `feat(lead-finder): website enrichment`.

### Task 4: Google Places discovery

**Files:**
- Create: `portal/bot/lead-finder/places.ts`
- Test: `portal/tests/bot/places.test.ts`

**Interfaces:**
- Consumes: `Prospect`.
- Produces: `discover(opts: { trade: string; state: "FL" | "GA"; cities: string[]; limit: number; apiKey: string }, fetchFn?: typeof fetch): Promise<Prospect[]>`; exported `DEFAULT_CITIES: Record<"FL" | "GA", string[]>`.

- [ ] **Step 1: Write failing tests** with a fake `fetchFn` returning Places `searchText` responses (`POST https://places.googleapis.com/v1/places:searchText`, field mask `places.id,places.displayName,places.nationalPhoneNumber,places.websiteUri`):
  - maps a place to a `Prospect` with `externalId` `places:<id>`, `state` from the search, `trade` from the option.
  - follows `nextPageToken` until `limit` is reached, then stops.
  - the same place ID from two cities appears once.
  - a non-200 response throws an `Error` whose message does not contain the API key.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement**; send the key in the `X-Goog-Api-Key` header, query `"<trade> in <city>, <state>"`. `DEFAULT_CITIES` holds roughly 10 largest metro cities per state.
- [ ] **Step 4: Run to confirm pass.**
- [ ] **Step 5: Commit** `feat(lead-finder): Google Places discovery`.

### Task 5: Optional phone-type lookup

**Files:**
- Create: `portal/bot/lead-finder/phoneType.ts`
- Test: `portal/tests/bot/phoneType.test.ts`

**Interfaces:**
- Produces: `makePhoneLookup(env: Record<string, string | undefined>, fetchFn?: typeof fetch): ((phone10: string) => Promise<string | undefined>) | null` (returns `null` unless `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` are set; the function returns Twilio's line type, e.g. `"mobile"`, `"landline"`, `"voip"`, or `undefined` on any error).

- [ ] **Step 1: Write failing tests**: returns `null` with no env; with env and a fake fetch returning `{ line_type_intelligence: { type: "mobile" } }` it returns `"mobile"`; on a 500 it returns `undefined`.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** with `GET https://lookups.twilio.com/v2/PhoneNumbers/+1<phone10>?Fields=line_type_intelligence` and Basic auth.
- [ ] **Step 4: Run to confirm pass.**
- [ ] **Step 5: Commit** `feat(lead-finder): optional Twilio phone type`.

### Task 6: Batch sender

**Files:**
- Create: `portal/bot/lead-finder/send.ts`
- Test: `portal/tests/bot/send.test.ts`

**Interfaces:**
- Consumes: `IntakeLead`.
- Produces: `sendLeads(leads: IntakeLead[], opts: { portalUrl: string; token: string }, fetchFn?: typeof fetch): Promise<{ created: number; duplicates: number; rejected: number; reasons: Record<string, number> }>`

- [ ] **Step 1: Write failing tests**:
  - 250 leads produce 3 POSTs of 100, 100, 50 to `<portalUrl>/api/leads/intake` with header `Authorization: Bearer <token>` and body `{ leads: [...] }`; counts are summed.
  - rejected reasons are tallied by text.
  - a 401 throws `Error("Portal rejected the token (401)")` and no further batches are sent.
  - a 500 throws and the error message does not contain the token.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** using the intake response shape `{ created, duplicates, rejected, results[] }`.
- [ ] **Step 4: Run to confirm pass.**
- [ ] **Step 5: Commit** `feat(lead-finder): batch sender`.

### Task 7: Sellbird CSV import

**Files:**
- Create: `portal/bot/lead-finder/sellbird.ts`
- Test: `portal/tests/bot/sellbird.test.ts`, fixture `portal/tests/bot/fixtures/sellbird-export.csv`

**Interfaces:**
- Produces: `parseCsv(text: string): Record<string, string>[]` (RFC 4180: quoted fields, commas and newlines inside quotes, `""` escapes, BOM stripped) and `rowsToProspects(rows: Record<string, string>[], opts: { trade: string; state: "FL" | "GA" }): Prospect[]`.

- [ ] **Step 1: Inspect a real export first.** Ask the user for one `sellbird export` file (or run `sellbird export` against its demo data in the read-only clone at `/home/user/ethanplusai/sellbird` if present) and write the real header names into the fixture. Do not guess column names.
- [ ] **Step 2: Write failing tests**: `parseCsv` handles quoted commas, embedded newlines and a BOM; `rowsToProspects` maps company, contact, phone, website, email from the fixture's real headers; rows whose email status is not deliverable (`verified`) are dropped; unknown columns are ignored; `externalId` is `sellbird:<website host or phone10>`.
- [ ] **Step 3: Run to confirm failure.**
- [ ] **Step 4: Implement** both functions; the header-to-field map is one constant at the top of the file.
- [ ] **Step 5: Run to confirm pass.**
- [ ] **Step 6: Commit** `feat(lead-finder): Sellbird CSV import`.

### Task 8: CLI, docs and scheduled workflow

**Files:**
- Create: `portal/bot/lead-finder/cli.ts`, `portal/bot/lead-finder/README.md`, `.github/workflows/lead-finder.yml`
- Modify: `portal/package.json` (add script `"lead-finder": "tsx bot/lead-finder/cli.ts"`)
- Test: `portal/tests/bot/cli.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces: `parseArgs(argv: string[], today?: Date): { mode: "discover" | "import-sellbird"; trade: string; state: "FL" | "GA"; limit: number; dryRun: boolean; file?: string }` and `pickRotation(today: Date): { trade: string; state: "FL" | "GA" }` (day-of-year index over `TRADES x ["FL","GA"]`, `TRADES = ["roofing","hvac","plumbing","electrical","landscaping","painting","pest control","cleaning"]`) and `run(argv: string[], env: Record<string, string | undefined>, deps?: { fetchFn?: typeof fetch }): Promise<number>` (exit code).

- [ ] **Step 1: Write failing tests**:
  - `--rotate` (no `--trade`/`--state`) uses `pickRotation(today)`; two consecutive days give different pairs and the cycle covers all 16 pairs.
  - `parseArgs(["--trade","roofing","--state","FL"])` defaults to `mode: "discover"`, `limit: 50`, `dryRun: false`; `import-sellbird --file x.csv --trade roofing --state GA` parses; a state other than FL/GA throws.
  - `run` with `--dry-run` and a fake fetch makes **no** call to the intake and prints a summary of what would be sent.
  - `run` returns `1` and prints which env var is missing (never its value) when `GOOGLE_PLACES_API_KEY`, `PORTAL_URL` or `LEADS_INTAKE_TOKEN` is absent.
  - Discovery path: prospects with websites are enriched and sent before those without; a drop reason summary is printed.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement the CLI** (discover, enrich with the phone lookup if configured, filter with `toIntakeLead`, send). Write a README covering env vars, both commands, `--dry-run`, and the manual Sellbird export flow.
- [ ] **Step 4: Add the workflow**: `workflow_dispatch` with `trade` and `state` inputs plus a **daily** `schedule` (cron `17 11 * * *`, running `npm run lead-finder -- --rotate`); it runs `npm ci && npm run lead-finder` in `portal/` using repo secrets `GOOGLE_PLACES_API_KEY`, `LEADS_INTAKE_TOKEN`, `PORTAL_URL`; guard the scheduled run with `if: secrets.GOOGLE_PLACES_API_KEY != ''` so it stays inert until secrets exist.
- [ ] **Step 5: Run** `npx tsc --noEmit` and `npx vitest run`. Expected: no type errors, all tests pass.
- [ ] **Step 6: Commit**, push, open a **draft** PR against `claude/wizardly-euler-r5nznu` with the PR footer, then subscribe to its activity.

---

## Self-review

- **Spec coverage:** discovery (T4), enrichment (T3, T2), filter with website optional (T1), optional phone type (T5), batch send and auth (T6), `--dry-run` and tags (T8, T1), Sellbird CSV import without its outreach (T7), GitHub Actions workflow (T8). No gaps.
- **Type consistency:** `Prospect`, `IntakeLead`, `toIntakeLead`, `enrichSite`, `discover`, `makePhoneLookup`, `sendLeads`, `parseCsv`, `rowsToProspects`, `parseArgs`, `run` are named identically wherever used.
- **Proportion:** signatures, test names and assertions only; no function bodies.
