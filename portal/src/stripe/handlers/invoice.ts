import type Stripe from "stripe";
import type { Invoice, InvoiceKind } from "@prisma/client";
import { db } from "@/lib/db";
import { clientForStripe } from "@/clients/subscriptions";
import { idOf, isCardFeeLine, isOnboardingLine, servicePeriodOf, subscriptionIdOf, netLineAmount } from "@/stripe/lines";

const fromTs = (t: number | null | undefined) => (t ? new Date(t * 1000) : null);

function kindOf(inv: Stripe.Invoice): InvoiceKind {
  if (subscriptionIdOf(inv)) return "SUBSCRIPTION";
  const k = inv.metadata?.kind;
  return k === "ONBOARDING" || k === "ACE_BATCH" ? k : "OTHER";
}

/** Invoice lifecycle order; events may arrive late, so a row never moves to a lower rank. */
const RANK: Record<string, number> = { draft: 0, open: 1, uncollectible: 2, paid: 3, void: 3 };
const rank = (s: string | null | undefined) => RANK[s ?? "draft"] ?? 0;

/**
 * When a bill was issued for its service period. Stripe's invoice period_start looks back one cycle
 * (items that accrued since the last invoice), so use the latest line service period start, else period_end.
 */
export function billedAtOf(inv: Stripe.Invoice): Date {
  const starts = (inv.lines?.data ?? []).map((l) => (l as { period?: { start?: number } }).period?.start).filter((s): s is number => !!s);
  const t = starts.length ? Math.max(...starts) : inv.period_end ?? inv.created;
  return fromTs(t) ?? new Date();
}

export type PaidMethod = { type: "card" | "us_bank_account" | string; funding: string | null; chargeId: string | null; /** The saved payment method that paid, to charge a late fee to it. */ paymentMethodId?: string | null; /** "Visa ending 4242", for the receipt. */ label?: string | null; /** Stripe's processing fee on the charge, when known. */ feeCents?: number | null };

/** Upserts the portal's copy of a Stripe invoice. Returns null when the customer isn't a known client. */
export async function upsertInvoiceFromStripe(
  inv: Stripe.Invoice,
  extra: { failedNow?: boolean; paid?: PaidMethod | null; backfilled?: boolean } = {},
): Promise<Invoice | null> {
  // Several companies can share a Stripe customer: the invoice's subscription decides which one it bills.
  const client = await clientForStripe(idOf(inv.customer as string), subscriptionIdOf(inv));
  if (!client) {
    console.info(`[stripe] invoice ${inv.id}: customer not linked to a client yet, skipped`);
    return null;
  }
  const lines = inv.lines?.data ?? [];
  // After discounts: a coupon on the subscription also reduces the fee lines, and commission is on what's left.
  const cardFeeCents = lines.filter(isCardFeeLine).reduce((n, l) => n + netLineAmount(l), 0);
  const onboardingCents = lines.filter(isOnboardingLine).reduce((n, l) => n + netLineAmount(l), 0);
  const legacyTax = (inv as unknown as { tax?: number | null }).tax;
  const taxCents = inv.total_taxes ? inv.total_taxes.reduce((n, x) => n + x.amount, 0) : legacyTax ?? 0;
  const discountCents = (inv.total_discount_amounts ?? []).reduce((n, d) => n + d.amount, 0);

  const data = {
    clientId: client.id,
    stripeSubscriptionId: subscriptionIdOf(inv),
    status: inv.status ?? "draft",
    subtotalCents: inv.subtotal,
    discountCents,
    cardFeeCents,
    onboardingCents,
    taxCents,
    totalCents: inv.total,
    // Marked "paid out of band" (paid outside Stripe): the whole invoice is paid.
    amountPaidCents: (inv as { paid_out_of_band?: boolean }).paid_out_of_band && inv.status === "paid" ? inv.total : inv.amount_paid ?? 0,
    paidAt: fromTs(inv.status_transitions?.paid_at),
    periodStart: fromTs(inv.period_start) ?? new Date(),
    periodEnd: fromTs(inv.period_end) ?? new Date(),
    servicePeriodStart: servicePeriodOf(inv)?.start ?? null,
    servicePeriodEnd: servicePeriodOf(inv)?.end ?? null,
    billedAt: billedAtOf(inv),
    dueAt: fromTs(inv.due_date),
    kind: kindOf(inv),
    ...(extra.paid ? { paymentMethodType: extra.paid.type, cardFunding: extra.paid.funding } : {}),
    ...(extra.paid?.feeCents != null ? { stripeFeeCents: extra.paid.feeCents } : {}),
  };

  const existing = await db.invoice.findUnique({ where: { stripeInvoiceId: inv.id! } });
  const firstFailedAt = extra.failedNow && !existing?.firstFailedAt ? new Date() : undefined;
  // A failure or a payment ends any "bank payment processing" hold.
  const clearProcessing = extra.failedNow || data.status === "paid" ? { processingSince: null } : {};
  if (existing && rank(existing.status) > rank(data.status)) {
    // Stale event (e.g. invoice.created delivered after invoice.paid): keep the newer state.
    return firstFailedAt ? db.invoice.update({ where: { id: existing.id }, data: { firstFailedAt } }) : existing;
  }

  return db.invoice.upsert({
    where: { stripeInvoiceId: inv.id! },
    // Only a row first created by the history backfill is marked; a webhook-created row never is.
    create: { stripeInvoiceId: inv.id!, ...data, firstFailedAt: firstFailedAt ?? null, backfilled: extra.backfilled ?? false },
    update: { ...data, ...clearProcessing, ...(firstFailedAt ? { firstFailedAt } : {}) },
  });
}
