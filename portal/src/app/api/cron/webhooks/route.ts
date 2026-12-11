import { retryUndeliveredEvents } from "@/stripe/webhookRetry";
import { syncOpenInvoices } from "@/billing/invoiceSync";
import { syncSubscriptionsAndCustomers } from "@/stripe/accountSync";
import { offerCardAndBankEverywhere } from "@/stripe/allowedMethods";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Three times a day: resends Stripe events that were never delivered, then re-checks bills against Stripe (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`). */
export async function GET(req: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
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
  const webhooks = await run("retry", () => retryUndeliveredEvents());
  // Safety net for anything a resend can't fix (e.g. an event older than a week): bills are re-read from Stripe itself.
  const invoiceSync = await run("invoiceSync", () => syncOpenInvoices());
  const accountSync = await run("accountSync", () => syncSubscriptionsAndCustomers());
  // Every autopay subscription (and its open bills) offers card and bank on Stripe's payment page.
  const allowedMethods = await run("allowedMethods", () => offerCardAndBankEverywhere());
  return Response.json({ webhooks, invoiceSync, accountSync, allowedMethods });
}
