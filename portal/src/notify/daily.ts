import { runDueBulk } from "@/notify/scheduled";
import { syncOnboardingCalls } from "@/onboarding/callSync";
import { db } from "@/lib/db";
import { runPaymentReminders } from "@/notify/payments";
import { runAceBatchReminders, runAceNotices } from "@/notify/ace";
import { runOnboardingReminders } from "@/onboarding/reminders";
import { runOwnerStuckAlerts } from "@/onboarding/owner";
import { runSuspensions } from "@/billing/suspension";
import { runPriceChanges } from "@/billing/priceChanges";
import { fillInvoiceSubscriptions } from "@/clients/invoiceSubscriptions";
import { runOutsidePaymentReminders } from "@/billing/outsidePayments";
import { syncOpenInvoices } from "@/billing/invoiceSync";
import { postMissedCommissions } from "@/commissions/engine";
import { fillStripeFees } from "@/stripe/fees";
import { fileWaitingReceipts } from "@/receipts/drive";
import { runWeeklyLeadsEmail } from "@/leads/weekly";

async function safely<T>(name: string, f: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await f();
  } catch (e) {
    console.error(`[daily] ${name} failed:`, (e as Error).message);
    return { error: (e as Error).message };
  }
}

/** Everything date-based, once a day (Vercel Cron). Each part is idempotent and isolated from the others. */

export async function runDaily(now: Date = new Date()) {
  // First, so each package's commission window sees its own invoices.
  const invoiceSubscriptions = await safely("invoiceSubscriptions", () => fillInvoiceSubscriptions());
  // Bills Stripe already shows as paid (e.g. paid outside the portal) are closed here, before any reminder goes out.
  const invoiceSync = await safely("invoiceSync", () => syncOpenInvoices());
  // A paid bill that earned no commission yet (e.g. the owner was set after the payment) is posted here.
  const missedCommissions = await safely("missedCommissions", () => postMissedCommissions(now));
  // Backup for the 15-minute job: scheduled "Send a message to clients" batches that are due.
  const scheduledMessages = await safely("scheduledMessages", () => runDueBulk({ budgetMs: 200_000 }));
  const stripeFees = await safely("stripeFees", () => fillStripeFees());
  // Receipts that missed Google Drive (it was down, or not set up yet) are filed here.
  const receipts = await safely("receipts", () => fileWaitingReceipts(60));
  // Mondays only, and only when the pipeline had news.
  const leadsWeekly = await safely("leadsWeekly", () => runWeeklyLeadsEmail(now));
  const payments = await safely("payments", () => runPaymentReminders(now));
  const ace = await safely("ace", () => runAceNotices(now));
  const aceBatches = await safely("aceBatches", () => runAceBatchReminders(now));
  // Before the onboarding reminders, so a client whose call is on the GHL calendar isn't reminded to book it.
  const onboardingCalls = await safely("onboardingCalls", () => syncOnboardingCalls({ now }));
  const onboarding = await safely("onboarding", () => runOnboardingReminders(now));
  // One email per onboarding owner listing their clients who have gone quiet.
  const ownerStuckAlerts = await safely("ownerStuckAlerts", () => runOwnerStuckAlerts(now));
  const priceChanges = await safely("priceChanges", () => runPriceChanges(now));
  const outsidePayments = await safely("outsidePayments", () => runOutsidePaymentReminders(now));
  // After the reminders, so a client gets the day-14 notice etc. before being suspended.
  const suspensions = await safely("suspensions", () => runSuspensions(now));
  // Notices that started sending but never finished (process died); they're not retried blindly
  // because the message may have gone out — surfaced here instead.
  const stuckNotices = await db.notification.count({ where: { status: "PENDING", createdAt: { lt: new Date(now.getTime() - 3600_000) } } });
  if (stuckNotices > 0) console.warn(`[daily] ${stuckNotices} notice(s) stuck mid-send; check the Notification log`);
  return { invoiceSubscriptions, invoiceSync, stripeFees, receipts, leadsWeekly, onboardingCalls, payments, ace, aceBatches, onboarding, priceChanges, outsidePayments, suspensions, stuckNotices, scheduledMessages, ownerStuckAlerts, missedCommissions };
}
