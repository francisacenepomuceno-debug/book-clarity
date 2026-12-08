# Lead finder bot: design

## Intent
Book Clarity has no paid prospecting tool (no Apollo). We want an automated bot that finds small businesses in the target trades in FL and GA from Google Maps and public web pages, and feeds them into the portal's existing lead pipeline so staff and nurture can work them.

## Goals
- Discover businesses by trade and state through the Google Places API.
- Enrich each one from its own website: contact email and owner/contact name.
- POST prospects in batches (max 100) to the existing `POST /api/leads/intake`, authenticated with `LEADS_INTAKE_TOKEN`.
- Safe to re-run: stable `externalId` (Google place ID) so the portal's dedupe does the work.
- Tag every lead `sourceTag: "lead-finder:<trade>-<state>"` (the portal's existing convention).

## Non-goals
- No changes to the portal's intake rules, schema, or UI.
- No scraping of Yelp, BBB or other sites whose terms forbid it. Directories can be added later as extra source modules returning the same lead shape.
- No paid data providers (Apollo, Clay, Lusha).
- Sellbird's cold-email, sending and reply features are never used (decided). Only its discovery/enrichment output is read.
- No sending of texts or email from the bot. Outreach stays in the portal (nurture, "Client notices" gating).

## Anti-goals
- A bot that floods staff with leads that the intake only rejects. We filter before sending.
- Guessed or fabricated emails. Only emails actually found on the business's own site are sent.

## Constraints
- Intake requires an email and a mobile number; state must be FL or GA; revenue, if given, at least $200k. Missing email means the lead is skipped (decided).
- Google Places needs `GOOGLE_PLACES_API_KEY`; the bot needs `PORTAL_URL` and `LEADS_INTAKE_TOKEN`. Secrets come from env only and are never logged.
- Website crawling is polite: honours robots.txt, one request at a time per host, short timeouts, a few pages per site (home, contact, about).

## Approaches considered
1. **Standalone script in the repo, scheduled by GitHub Actions or run by hand. (Chosen.)** Decoupled from Vercel timeouts, easy to run per trade/state. Cost: a second thing to run.
2. Vercel cron route in the portal. Simplest, but crawling and lookups risk function timeouts.
3. Playwright scraping of directories. More data but brittle and against several sites' terms.

## Design
- Location: `portal/bot/lead-finder/` (TypeScript, run with `tsx`), with its own Vitest tests for the pure parts.
- Pipeline per run (`--trade roofing --state FL [--limit 50] [--dry-run]`):
  1. **Discover:** Places Text Search ("roofing contractor in <city>, FL") over a configurable city list, paged, collecting name, phone, website, place ID.
  2. **Enrich:** fetch the website's home/contact/about pages; extract `mailto:` and plain-text emails (ignoring image/placeholder and no-reply addresses, preferring same-domain ones), plus a contact name when clearly labelled.
  3. **Filter:** drop with a logged reason only if there is no email or no phone. A website is optional but preferred: it is the main source of emails, so businesses with one are enriched first and sent first, and the website is passed to the portal when present. A business with no website is still kept if an email is available from another source (the Places listing itself has none, so in practice these are rare).
  4. **Phone type:** optional Twilio Lookup, enabled only if its env vars are set; sets `phoneType` so the portal can reject landlines/VoIP. If not configured, `phoneType` is omitted and staff verify (**my call**, since you didn't pick; it avoids a paid service by default).
  5. **Send:** batches of up to 100 to the intake; print created / duplicate / rejected counts and reasons.
- **Sellbird CSV import (optional second source):** `import-sellbird --file export.csv --trade roofing --state FL` reads the CSV from `sellbird export` (a separate Python/AGPL tool, run by hand; none of its code is copied into this repo), maps rows to the portal lead shape, applies the same filter (email and phone required, only addresses Sellbird marked deliverable), tags `sourceTag: "lead-finder:sellbird-<trade>-<state>"`, and sends through the same batch sender. Column mapping is confirmed against a real export; unknown columns are ignored.
- `--dry-run` prints what would be sent and sends nothing.
- Optional GitHub Actions workflow (manual trigger plus weekly schedule), reading secrets from repo secrets. Off until you add the secrets.

## Left to the builder
City lists per state, trade list, email-ranking heuristics, retry/backoff details, log format.

## Open items for you after merge (not code)
Create a Google Places API key; decide whether to enable Twilio Lookup; confirm `LEADS_INTAKE_TOKEN` is set on Vercel.
