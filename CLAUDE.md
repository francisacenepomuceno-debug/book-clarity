# Book Clarity LLC: project notes for Claude

The client portal lives in `portal/` (Next.js 16, Prisma 7/Postgres, Stripe, GoHighLevel (GHL), Vitest). Live at
book-clarity-portal.vercel.app, deployed from branch `claude/wizardly-euler-r5nznu`.

## People
- The user is the **Super Admin**. **Jose (Cortes)** and **Albert (Assad)** are **Owners**. "Alex" is Alexander Perez (a GHL user).

## Workflow rules
- Build on a new branch from `origin/claude/wizardly-euler-r5nznu`, commit, push, open a **draft** PR, then subscribe to its activity.
- **Merge only when the user says "merge it."** Never merge on your own.
- GitHub: only `gh api` REST works (no `gh pr`, no GraphQL). PR bodies end with the "Generated with Claude Code" line and session link.
- Run `npx tsc --noEmit` and the full `npx vitest run` before pushing. Tests need a local Postgres and `DATABASE_URL` / `TEST_DATABASE_URL`.
- Never print or repeat tokens or secrets (a GHL token was exposed once and rotated). Don't put the user's personal email in outside services; use company-inbox aliases for test contacts.

## Parked (do not build unless asked)
- Executive approval step; Stripe Connect payouts.

## Things that are easy to get wrong
- **Notices** (`src/notify/send.ts`): each notice `key` is sent at most once, including ones recorded as SKIPPED. A resend needs a new unique key. Notices only send when "Client notices" is ON (Launch page) and GHL is configured.
- **Stripe is the source of truth for client contact details** (name, email, phone). Edit them through `updateClientDetails` (`src/clients/details.ts`) so Stripe is updated first, or the next sync reverts the change. One Stripe customer can be shared by several Client records (companies).
- **Onboarding finish:** a client is Done only when the call is booked, staff confirmed it took place ("No show" sends a reschedule notice and sends them back to booking), and the QuickBooks invite was accepted or skipped (`src/onboarding/finish.ts`). Admin, Owner and Super Admin confirm (`onboarding.confirm`). Call reminders (1 week, 1 day, 1 hour, 10 minutes) and new call bookings run in the 15-minute meetings cron.
- **Package price increases** (Settings → Packages): the package switches to the new price on the start date, for NEW clients only. Current clients are never emailed or moved by it (the old notice-and-move path and its switch were removed); their prices are changed by hand in Stripe and by the price sheet that was sent.
- **Payment update links:** `/pay/update/<token>` opens Stripe's billing portal for the whole customer (it does not change a method pinned on a subscription). `/pay/method/<token>` (`src/notify/methodLink.ts`) is keyed on one subscription: the saved method is set on that subscription only, and the customer's default is left alone. Emails sent by hand use the per-account link; Reports → Payment update links lists both.
- **Reports** count money on the cleared (paid) date.
- **Commission:** `monthsBeforePortal` of 12 means the commission window is full. Paused clients are excluded from expected commission.
- **Pause** uses Stripe `pause_collection` (void) plus `bc_paused` metadata; only Super Admin and Owners can pause or resume.
- **Webhook health alert** (`src/stripe/webhookHealth.ts`): the 01/09/17 UTC cron first checks that Stripe's payment news is reaching the portal (endpoint exists, enabled, subscribed to every type in `HANDLED_EVENT_TYPES`; no event undelivered 6+ hours; no received event stuck unprocessed) and emails the alert address once a day per set of problems (Settings → Onboarding, default info@book-clarity.com; if cleared, every Owner and the Super Admin). It uses `staff: true` on the notice, so it sends even when "Client notices" is off. Adding a handled event type means subscribing the Stripe endpoint to it, or the alert fires.
- **Chargebacks** (`src/stripe/handlers/dispute.ts`, `charge.dispute.created` / `.closed`): each is recorded in `Dispute` and the Owners and Super Admin are emailed (staff notice, sent even with Client notices off). Commission is NOT held while a dispute is open; a LOST one is treated like a refund: commission is clawed back for the package share (`refundKey` `dispute:<id>`), `Invoice.disputeLostCents` and `refundedPackageCents` go up, and Reports count it with refunds. Won and refunded ones change nothing. The Stripe webhook endpoint must be subscribed to both events (the health alert fires until it is).
- **Vercel previews** (`src/lib/deployEnv.ts`, `scripts/vercel-build.ts`): every PR gets a preview deployment, and with the Neon integration it can share the production database. So the build (`npm run vercel-build`) runs `prisma migrate deploy` only on production (`VERCEL_ENV` is not `preview`); `MIGRATE_PREVIEW=1` migrates a preview that has its own database. `sendNotice` sends nothing on a preview, staff alerts included, and writes no log row (so the live site can still send that key); `ALLOW_PREVIEW_MESSAGES=1` lifts it for a preview wired to test contacts only. Login codes (`src/auth/smsCode.ts`) are not blocked. A migration is applied to the live database when the PR is merged and the deploy branch builds, not by its preview, so write migrations that old code can run against.
- **Bulk lead email** (`src/leads/bulk.ts`, `src/leads/unsubscribe.ts`): every email carries the company mailing address (Settings → Onboarding; bulk email refuses to send until it is set) and a signed unsubscribe link (`/unsubscribe/<token>`, public, needs a click). Unsubscribing sets `Lead.unsubscribedAt`, adds a note, and bulk email skips that lead from then on. It does not touch GHL's own do-not-disturb or the GHL nurture workflow, and the email has no `List-Unsubscribe` header (messages go out through GHL).
- Cron jobs (`vercel.json`): daily 13:00 UTC, webhook retry and Stripe sync 01/09/17 UTC, meeting series every 15 minutes (fewer runs let the Neon database sleep and cost less).
