import type Stripe from "stripe";
import { getStripe } from "@/stripe/client";
import { writeAudit } from "@/audit/log";

const WANTED = ["card", "us_bank_account"] as const;

export type AllowedMethodsResult = { checked: number; updated: number; invoicesUpdated: number; failed: number };

type Types = Stripe.Subscription.PaymentSettings.PaymentMethodType[];

/** The list to save: whatever is already allowed plus card and bank account; null when nothing needs to change. */
export function withCardAndBank(current: readonly string[] | null | undefined): string[] | null {
  const have = new Set(current ?? []);
  if (WANTED.every((t) => have.has(t))) return null;
  return [...have, ...WANTED.filter((t) => !have.has(t))];
}

/**
 * Makes every autopay subscription offer both card and bank account (new ones already do). Stripe's hosted invoice
 * page only shows the methods set on the subscription/invoice, so older subscriptions showed bank only. Open
 * (unpaid) invoices are updated too, best effort. Idempotent: subscriptions that already offer both are skipped.
 */
export async function offerCardAndBankEverywhere(stripe: Stripe = getStripe()): Promise<AllowedMethodsResult> {
  const result: AllowedMethodsResult = { checked: 0, updated: 0, invoicesUpdated: 0, failed: 0 };
  for await (const sub of stripe.subscriptions.list({ status: "all", limit: 100 })) {
    if (!["active", "past_due", "trialing"].includes(sub.status)) continue;
    // Clients who pay outside Stripe get emailed invoices with their own settings.
    if (sub.collection_method !== "charge_automatically") continue;
    result.checked++;
    const next = withCardAndBank(sub.payment_settings?.payment_method_types);
    if (!next) continue;
    try {
      await stripe.subscriptions.update(sub.id, { payment_settings: { payment_method_types: next as Types } });
      result.updated++;
      await writeAudit({ actorId: null, action: "payment_methods_widened", entity: "Subscription", entityId: sub.id, after: { paymentMethodTypes: next } });
    } catch (e) {
      result.failed++;
      console.error(`[allowed-methods] subscription ${sub.id}:`, (e as Error).message);
      continue;
    }
    try {
      for await (const inv of stripe.invoices.list({ subscription: sub.id, status: "open", limit: 20 })) {
        const invNext = withCardAndBank(inv.payment_settings?.payment_method_types);
        if (!invNext) continue;
        await stripe.invoices.update(inv.id!, { payment_settings: { payment_method_types: invNext as Types } });
        result.invoicesUpdated++;
      }
    } catch (e) {
      // Stripe may refuse to change a finalized invoice; the portal's payment link still offers both.
      console.warn(`[allowed-methods] open invoices of ${sub.id}:`, (e as Error).message);
    }
  }
  return result;
}
