# Lead finder bot

Finds FL/GA trade businesses (Google Places plus each business's own website) and sends them to the portal's
`POST /api/leads/intake`. The portal dedupes, rejects what doesn't fit, and keeps rejects in the Rejected list.

A lead is sent only if it has an **email** (found on the business's own site) and a **phone**. A website is optional
but is where emails come from, so businesses with one are tried first.

## Run it

```bash
cd portal
export GOOGLE_PLACES_API_KEY=...   PORTAL_URL=https://book-clarity-portal.vercel.app   LEADS_INTAKE_TOKEN=...
npm run lead-finder -- --trade roofing --state FL --limit 50 --dry-run   # prints, sends nothing
npm run lead-finder -- --trade roofing --state FL --limit 50             # sends
npm run lead-finder -- --rotate                                          # today's trade and state (used by the daily job)
```

Optional: set `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` to check each number's line type; landlines and VoIP are
then rejected by the portal. Without them the phone type is left blank and staff verify.

## Daily limit

Each run adds at most **10 new leads** to the portal (`--max-new N` changes it for a manual run). Only leads the portal
accepts count; duplicates and rejects don't use up the 10. The bot sends in small batches and stops as soon as 10 are
created, then says how many found leads were left unsent. The daily job runs once a day, so that is 10 a day. The limit
is per run, not per day: a manual run on the same day adds its own 10.

## Daily schedule

`.github/workflows/lead-finder.yml` runs every day at 11:17 UTC and walks 8 trades x FL/GA (16 pairs). It does nothing
until the repo secrets `GOOGLE_PLACES_API_KEY`, `LEADS_INTAKE_TOKEN` and `PORTAL_URL` exist. GitHub only runs
scheduled workflows from the repository's default branch. You can also run it by hand from the Actions tab.

## Sellbird import (optional, manual)

Run `sellbird export` in Sellbird (a separate tool; none of its code is used here, and its outreach is never used), then:

```bash
npm run lead-finder -- import-sellbird --file export.csv --trade roofing --state FL
```

Only rows with `email_status` = `verified` are imported. Sellbird's export has no phone column, so a missing phone is
looked up on Google Places and accepted only when the listing's website is the same site as the row's.
