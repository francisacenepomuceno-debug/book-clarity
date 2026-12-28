import { hasBearer } from "@/lib/secrets";
import { retryUndeliveredEvents } from "@/stripe/webhookRetry";
import { runWebhookHealth } from "@/stripe/webhookHealth";
import { syncOpenInvoices } from "@/billing/invoiceSync";
import { syncSubscriptionsAndCustomers } from "@/stripe/accountSync";
import { offerCardAndBankEverywhere } from "@/stripe/allowedMethods";
import { catchUpRefunds } from "@/stripe/refundCatchUp";
import { recordCronRun, runCronHealth } from "@/health/cron";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Three times a day: checks that Stripe's payment news is reaching the portal (and emails the Owners if not), resends events that were never delivered, then re-checks bills against Stripe (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`). */
export async function GET(req: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!hasBearer(req, secret)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const run = async <T,>(name: string, f: () => Promise<T>) => {
    try {
      return await f();
    } catch (e) {
      console.error(`[webhooks-cron] ${name} failed:`, (e as Error).message);
      return { error: (e as Error).message };
    }
  };
  const result = await recordCronRun("webhooks", async () => {
    // First, so the check sees what the last run could not fix, before this run resends anything.
    const health = await run("health", () => runWebhookHealth());
    const webhooks = await run("retry", () => retryUndeliveredEvents());
    // Refunds the portal missed (it must take the commission back for each).
    const refunds = await run("refunds", () => catchUpRefunds());
    // Safety net for anything a resend can't fix (e.g. an event older than a week): bills are re-read from Stripe itself.
    const invoiceSync = await run("invoiceSync", () => syncOpenInvoices());
    const accountSync = await run("accountSync", () => syncSubscriptionsAndCustomers());
    // Every autopay subscription (and its open bills) offers card and bank on Stripe's payment page.
    const allowedMethods = await run("allowedMethods", () => offerCardAndBankEverywhere());
    return { health, webhooks, refunds, invoiceSync, accountSync, allowedMethods };
  });
  await runCronHealth();
  return Response.json(result);
}
