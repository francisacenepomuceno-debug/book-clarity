# Putting the Book Clarity Portal on Vercel

This takes about 20 minutes. You need to be signed in to Vercel (with the GitHub account that owns `book-clarity`), Stripe and an authenticator app on your phone.

> **Plan:** Vercel's free Hobby plan is for non-commercial use only, so a business portal needs **Vercel Pro** (about $20/month). The Neon Postgres free tier is enough to start.

## 1. Branch

The portal is on the repository's default branch, so Vercel deploys it from there. Nothing to do here.

## 2. Create the Vercel project

1. In Vercel, go to **Add New… → Project** and import the `book-clarity` repository.
2. Set **Root Directory** to `portal`. Vercel detects Next.js and uses the build command `npm run vercel-build`, which also sets up the database tables.
3. **Don't deploy yet.** Click into **Environment Variables** first, or cancel the first deploy if it starts on its own; it fails until steps 3–4 are done.

## 3. Add the database

1. In the project, open **Storage → Create Database → Neon (Postgres)**.
2. Pick a region close to you, such as US East, and **connect it to this project** for all environments.
3. This adds `DATABASE_URL` and `DATABASE_URL_UNPOOLED` automatically.

## 4. Add the settings

In **Settings → Environment Variables**, add the following:

| Name | Value |
|---|---|
| `STRIPE_SECRET_KEY` | A new **restricted** Stripe key with the permissions listed in **"The Stripe key"** at the end of this guide (Stripe → Developers → API keys → Create restricted key). Don't use the full secret key. |
| `AUTH_SECRET` | A random value of 64 or more characters. Use your password manager's generator. It signs sign-in sessions; changing it signs everyone out. |
| `SETUP_TOKEN` | A setup code you make up, of 20 or more characters. It's used once in step 6. |
| `BUSINESS_TZ` | `America/New_York`, or your time zone. |
| `PORTAL_BASE_URL` | Your site's address, e.g. `https://<your-project>.vercel.app`, with no slash at the end. **Required:** every link in client emails and texts is built from it. Until it's set, no messages are sent. Update it if you add your own domain (step 8). |
| `CRON_SECRET` | A random value of 32 or more characters. Vercel uses it to run the daily reminder job; without it, no date-based reminders go out. |
| `GHL_API_TOKEN` | Book Clarity's GHL Private Integration token (step 6b). Leave it empty until you're ready; messages are just logged as skipped. |
| `GHL_LOCATION_ID` | Book Clarity's GHL sub-account (location) ID (step 6b). |
| `STRIPE_WEBHOOK_SECRET` | Leave this for step 7. |

## 5. Deploy

Go to **Deployments → Redeploy**, or push to the production branch. When it finishes, open the site at `https://<your-project>.vercel.app`.

## 6. Create your Super Admin login (once)

1. Go to `https://<your-project>.vercel.app/setup`.
2. Enter the `SETUP_TOKEN`, your email and your name.
3. The page shows your **temporary password** and an **authenticator QR code** once:
   - Scan the QR code with Google Authenticator, Microsoft Authenticator or 1Password.
   - Save the password in your password manager.
4. Sign in at `/login` with your email, the password and the 6-digit code.
5. **Delete `SETUP_TOKEN`** in Vercel → Environment Variables. The setup page stops working anyway once a user exists.
6. Open **Users**, in the top bar, and add the team:
   - Jose and Albert: **Owner**. They get a password and an authenticator QR code.
   - Alex, Rochelle and Henry: **Admin**. They get a password only.

   Each person's details are shown once. Send them privately.

## 6b. Connect Book Clarity's GHL (for reminders and notices)

Use **Book Clarity's own GHL account** (not any other business's sub-account).

1. In GHL, open the Book Clarity sub-account → **Settings → Private Integrations → Create new integration**.
2. Give it the scopes **contacts.write**, **contacts.readonly**, **conversations/message.write**, **conversations.readonly**, **calendars.readonly** and **calendars/events.readonly** (the last two let the portal see onboarding calls booked on your calendar).
3. Copy the token into Vercel as `GHL_API_TOKEN`, and the sub-account's **Location ID** (Settings → Business Profile) as `GHL_LOCATION_ID`. Redeploy.
4. Make sure the sub-account can send email (a sending domain) and SMS (a phone number) in GHL.
5. **Onboarding call calendar:** in GHL, open **Calendars**, then the onboarding-call calendar's settings. Copy:
   - its **booking link** (Share / Permanent link), and
   - its **calendar ID** (shown in the calendar's settings or at the end of its edit page address).

   Paste both into the portal under **Settings → Onboarding**. The portal then checks the calendar when a new client reaches the last onboarding step, when they press "I've booked my call", and once a day. It shows the call's date and time on the Onboarding page and the client's page, and flags cancellations. Clients are matched by email, so they should book with the email they onboarded with; if the portal can't find the booking, the client's "I've booked my call" still counts.

Messages appear in each contact's GHL **Conversations**. The schedule lives in the portal: 3 days before a charge; on a decline and days 3, 7 and 14; an Owner alert at day 21; ACE clients 60, 30 and 14 days before their prepaid period ends; ACE batch reminders at 7 and 14 days.

## 7. Connect Stripe's live updates

1. In Stripe, go to **Developers → Webhooks → Add endpoint**.
2. Set the URL to `https://<your-project>.vercel.app/api/stripe/webhook`.
3. Select these events:
   - `invoice.created`, `invoice.finalized`, `invoice.updated`, `invoice.paid`, `invoice.payment_failed`, `invoice.voided`, `invoice.marked_uncollectible`
   - `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`
   - `customer.updated`
   - `invoice.upcoming`, `charge.refunded`, `checkout.session.completed`
   - `payment_intent.processing` (bank payments clearing) and `setup_intent.succeeded` (a new client saved their bank account or card during onboarding)
4. Copy the endpoint's **Signing secret** (it starts `whsec_`) into Vercel as `STRIPE_WEBHOOK_SECRET`, then **Redeploy**.
5. In Stripe, the endpoint's next deliveries should show **200 OK**.

## 7b. Stop Stripe's own reminder emails

The portal sends reminders through GHL, so turn off Stripe's duplicates the same day GHL is connected: in Stripe, **Settings → Billing → Subscriptions and emails**, turn off the emails for **failed payments** and **upcoming renewals**. Keep **Smart Retries** on. Also:
- Turn off Stripe's reminder emails for **invoices sent to customers** (the ACE batch invoices). The portal sends those reminders to ACE through GHL.
- Set the **upcoming renewal events** lead time to **3 days** (Settings → Billing → Subscriptions and emails). The portal's "payment coming up" notice uses it.
- In the **Customer portal** settings, allow updating payment methods with **card and US bank account (ACH)**. Turn **off** cancelling subscriptions and changing plans. The "update payment method" link in reminders opens only the payment-method page, but this keeps anything else off. Also enable the **Customer portal** (Settings → Billing → Customer portal) with "update payment methods" allowed; the "update payment method" links use it.

## 7c. Load past invoices for Reports (once)

Reports read the portal's own copy of your Stripe invoices. New invoices arrive by webhook; this copies the history. It only reads from Stripe and is safe to run again.

1. Open the portal's dashboard once, so your existing clients are synced.
2. As the Super Admin, open **Launch** and press **Load invoice history** (default start date 2025-01-01). It takes up to a few minutes and ticks the checklist item when done.

   (Or, from a computer with the production `DATABASE_URL` and `STRIPE_SECRET_KEY` set, in the `portal` folder: `npx tsx scripts/backfill-invoices.ts --since 2025-01-01`.)

It is designed to be safe on live data:
- Old unpaid invoices are copied without a "failed on" date, so they never trigger payment reminders or suspension.
- Copied invoices never earn commission or count toward a client's 12 commission months; months paid before the portal are entered on each client ("months before the portal") instead.
- Clients who have left (all their subscriptions cancelled) are added as ended clients, so past revenue includes them. ACE's own Stripe customer is skipped.

## 7c-2. Receipts in Google Drive

Every payment gets a receipt: emailed to the client and filed as a PDF in that client's own folder inside the **Client Receipts** folder in Google Drive. The portal needs its own Google sign-in for this (a "service account"). Set it up once:

1. Go to <https://console.cloud.google.com/>, create a project (any name, e.g. "Book Clarity Portal"), and under **APIs & Services → Library** enable the **Google Drive API**.
2. **APIs & Services → Credentials → Create credentials → Service account**. Name it "Book Clarity receipts" and finish (no roles needed).
3. Open the new service account → **Keys → Add key → Create new key → JSON**. A file downloads. Keep it private.
4. In Vercel (Settings → Environment Variables), add **`GOOGLE_SERVICE_ACCOUNT_JSON`** and paste the **whole contents** of that JSON file. Redeploy.
5. **Use a shared drive.** A service account has no storage of its own, so it can't create files in a normal "My Drive" folder (Google answers "Service Accounts do not have storage quota"). Create a **shared drive** (e.g. "Book Clarity Client Receipts"), add the service account's email as a **Content manager** member, and set `GOOGLE_DRIVE_RECEIPTS_FOLDER_ID` to the shared drive's ID (the last part of its link). Folders saved earlier that are not in that drive are ignored and new ones are made. Without shared drives (an older Workspace plan), set `GOOGLE_DRIVE_IMPERSONATE` to the folder owner's address (e.g. info@book-clarity.com) and authorize the service account's client ID for the scope `https://www.googleapis.com/auth/drive` under Admin console → Security → API controls → Domain-wide delegation; the receipts are then that person's files. Otherwise, in Google Drive, open the **Client Receipts** folder → **Share**, and add the service account's email address (it looks like `book-clarity-receipts@your-project.iam.gserviceaccount.com`, and is in the JSON as `client_email`) as an **Editor**.
6. Optional: `GOOGLE_DRIVE_RECEIPTS_FOLDER_ID` changes which folder receipts go in (the long ID at the end of the folder's link). If you leave it out, the portal uses the Client Receipts folder it was set up with.
7. As the Super Admin, open **Launch → Payment receipts in Google Drive**. It should say **connected**. Press **Create and file past receipts** to make receipts for payments already in the portal (filed to Drive only, never emailed); press it again until nothing is waiting.

**ACE batches** work the same way: when ACE pays a batch (through Stripe, or when you press **Record payment received**), ACE's billing contact (set on the Packages page) is emailed a receipt and a PDF is filed in an **ACE** folder inside Client Receipts. Batches you enter as already paid, and past batches, are filed to Drive only.

New payments are filed the moment they're paid. If Google is down or not set up, the receipt is kept and the daily job files it later.

**Turn off Stripe's own receipts** so clients don't get two: in Stripe, **Settings → Customer emails**, turn off **Successful payments**.

## 7c-3. Leads pipeline (before onboarding)

The **Leads** page is the sales pipeline in front of onboarding: New lead → Pending introduction → Contacted/discovery → Proposal sent → Committed (hands off to Start onboarding), plus Nurture and Lost (with a reason). Everyone with access can look; only the pipeline owner (Jose) and the Super Admin move, edit and convert leads. Albert can see everything, add leads and leave notes.

1. **Pick the owner.** As the Super Admin, open **Leads → Who owns the pipeline**, choose Jose as the owner and his executive record as who earns commission. Commission on a converted lead is the usual 10% in total. A lead from a referral partner gives all 10% to that partner's executive (Albert gets all of it). For bot leads, use the **Commission on bot leads** dropdown on the same panel: the owner (default), one person, or a 5%/5% split. Anything typed in by hand goes to the owner. You can change it on the lead before converting.
2. **Referral partners.** **Leads → Referral partners**: add Albert (link him to his executive record). His private link goes on a form anyone can fill in; each submission becomes a lead credited to him.
3. **Lead-finder bot.** In Vercel add **`LEADS_INTAKE_TOKEN`** (any long random string) and give the same value to the bot. It POSTs leads to `/api/leads/intake` with `Authorization: Bearer <token>` (see **Leads → Ideal lead profile** for the format). Every lead needs an **email, a mobile number and a state of FL or GA**; a website is optional but stored, and an estimated yearly revenue under $200,000 is rejected (no estimate is allowed, and shows as "revenue unknown"). The bot should look for home-service trades (roofing, siding, HVAC, plumbing, landscaping, contracting). Duplicates of leads and clients are skipped, and the pipeline owner is emailed for each new lead.
4. **Nurture follow-up (optional, when the GHL sequence exists).** Add **`GHL_NURTURE_WORKFLOW_ID`** (the workflow's ID in GHL). A lead moved to Nurture, or Lost with the reason "Not now", is added to that workflow; moving them back to an active stage removes them. Until it's set, moves still work and nothing is sent.

## 7d. Go-live: move existing clients in, then switch on

Do these in order. Nothing here changes anything in Stripe. Client notices, automatic suspension of unpaid clients and the 3% card fee stay **off** until step 9.

**Already running the portal with notices going out?** This update keeps them on: if any notice was sent before, notices are recorded as on. A new portal starts with them off.

1. **Sync clients:** open the dashboard once. Every Stripe subscription becomes a portal client, and each is linked to its package when the package name or Stripe price matches.
2. **Load history:** run the backfill (section 7c).
3. **Packages:** on the Packages page, set each package's Stripe price and check its contract. The page lists any client that isn't linked to a package yet.
4. **Past ACE batches:** on the ACE page, add each past batch with **Already paid** and **Historical** ticked. Historical batches never post the months 1–6 commission again, because it was already settled.
5. **Commission spreadsheet:** go to Commissions → **Import the commission spreadsheet** and download the template.
   - Fill it in, and set **"Commission settled outside the portal up to"** to the day after the last commission you paid by hand.
   - Payments before that date never earn in the portal, so they're never paid twice.
   - Upload the file and check the preview's **"Commission Apply will post now"** column, then press **Apply**.
   - Rows that don't match are listed for you to fix; importing again is safe.
6. **Fix what's left:** fix the import's unmatched rows and the Commissions → "Clients without an owner" list.
7. **Checklist:** the Super Admin opens **Launch** (top bar). Work through the automatic checks and tick each manual item when it's done:
   - surcharge registration;
   - telling card clients about the fee;
   - Stripe's own reminder emails off;
   - customer portal set up;
   - webhook events on;
   - a test-mode run;
   - history loaded.
8. **Before notices go on,** every active ACE client must have a start date (step 5 or the ACE page), so no prepaid client is reminded to pay.
9. **Turn on client notices** on the Launch page. Then **turn on the card fee** once card-paying clients have had notice.

## 8. Optional: your own address

To use your own address, such as `portal.bookclarity.com`:

1. In Vercel, go to **Settings → Domains** and add the domain.
2. Add the DNS record Vercel shows at your domain provider.
3. Update the Stripe webhook URL to the new address.

## The Stripe key

The portal writes to Stripe for discounts, price changes, onboarding payments, ACE invoices, marking outside payments paid and auto-suspend. Create a **restricted key** (Stripe → Developers → API keys → Create restricted key) with exactly these permissions and leave everything else at **None**:

| Resource | Permission | Used for |
|---|---|---|
| Customers | **Write** | Onboarding new clients; saving their payment method |
| Subscriptions | **Write** | Discounts, revert to list price, package price changes, auto-suspend, ACE continuations |
| Invoices (includes invoice items) | **Write** | ACE batch invoices, onboarding fees, marking outside payments paid, voiding |
| Prices | **Write** | Package prices, price changes, discounted prices |
| Products | Read | Matching packages to Stripe products |
| Coupons | **Write** | Discounts |
| Refunds | **Write** | Refunds from client pages |
| Checkout Sessions | **Write** | Onboarding and ACE card payments |
| Customer portal | **Write** | "Update payment method" links in reminders |
| Charges and Payment Intents | Read | Payment status, bank payments clearing |
| Payment Methods | Read | Card vs. bank, for the card fee |
| Setup Intents | Read | New clients saving a bank account or card |

If a permission is missing, that one action shows an error in the portal and nothing else is changed.

Before the card fee is switched on, it must be checked end to end with a Stripe test-mode key, and the surcharge rules confirmed.

**Weekly leads email.** The daily job (13:00 UTC, which is 8 or 9 am in New York) emails the weekly leads update to every Owner and the Super Admin on Mondays, but only if something happened in the past 7 days (a lead added, moved or noted, a lead committed, a client onboarded). Weeks with no news send nothing. It goes through GHL, so it needs "Client notices" ON. The **Email this update** button on the Weekly update page sends it on demand.
