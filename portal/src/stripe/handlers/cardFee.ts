import type Stripe from "stripe";
import { CARD_FEE_DESCRIPTION, decideCardFee, feeMethodType } from "@/domain/cardFee";
import { getFeeSettings } from "@/settings/cardFee";
import { writeAudit } from "@/audit/log";
import { CARD_FEE_METADATA_KEY, idOf, isCardFeeLine, subscriptionIdOf } from "@/stripe/lines";
import type { PaidMethod } from "@/stripe/handlers/invoice";

const SUBSCRIPTION_REASONS = new Set(["subscription_cycle", "subscription_create"]);
const REFUND_METADATA_KEY = "bc_card_fee_refund";

type PmLike = { type?: string; card?: { funding?: string; brand?: string | null; wallet?: { type?: string | null } | null } | null } | null;

async function defaultPaymentMethod(inv: Stripe.Invoice, stripe: Stripe): Promise<{ pm: PmLike; state: string | null }> {
  const subId = subscriptionIdOf(inv);
  const sub = subId ? await stripe.subscriptions.retrieve(subId, { expand: ["default_payment_method"] }) : null;
  const customer = (await stripe.customers.retrieve(idOf(inv.customer as string)!, {
    expand: ["invoice_settings.default_payment_method"],
  })) as Stripe.Customer;
  const pm = (sub?.default_payment_method ?? customer.invoice_settings?.default_payment_method ?? null) as PmLike;
  return { pm: typeof pm === "object" ? pm : null, state: customer.address?.state ?? null };
}

/**
 * On invoice.created (draft, ~1 hour before finalising): add the 3% line for credit cards.
 * Skips invoices that already carry any card-fee line, including legacy "3% Credit Card Fee" subscription items.
 */
export async function applyCardFeeToDraft(
  payload: Stripe.Invoice,
  stripe: Stripe,
): Promise<"added" | "skipped_not_draft" | "skipped_exists" | "skipped_rule" | "skipped_gone"> {
  if (payload.status !== "draft") return "skipped_not_draft";
  // The event payload is a snapshot; decide from the invoice as it is now (retries, late deliveries).
  let inv: Stripe.Invoice;
  try {
    inv = await stripe.invoices.retrieve(payload.id!);
  } catch (e) {
    // A draft that was deleted after the event was sent (a manual draft someone threw away) has nothing to add a fee to.
    // Treat it as done: throwing would make the webhook fail and Stripe retry the event for days.
    if ((e as { code?: string }).code === "resource_missing") return skip(payload.id!, "skipped_gone", "invoice no longer exists");
    throw e;
  }
  if (inv.status !== "draft") return skip(inv.id!, "skipped_not_draft", `invoice is ${inv.status}`);
  const lines = inv.lines?.has_more
    ? await stripe.invoices.listLineItems(inv.id!, { limit: 100 }).autoPagingToArray({ limit: 1000 })
    : inv.lines?.data ?? [];
  if (lines.some(isCardFeeLine)) return "skipped_exists";
  if (!SUBSCRIPTION_REASONS.has(inv.billing_reason ?? "")) return "skipped_rule";

  const settings = await getFeeSettings();
  if (!settings.enabled) return "skipped_rule";

  const { pm, state } = await defaultPaymentMethod(inv, stripe);
  const discounts = (inv.total_discount_amounts ?? []).reduce((n, d) => n + d.amount, 0);
  const decision = decideCardFee({
    baseCents: inv.subtotal - discounts,
    paymentMethodType: feeMethodType(pm?.type, pm?.card),
    cardFunding: feeMethodType(pm?.type, pm?.card) === "card" ? ((pm?.card?.funding ?? "unknown") as "credit") : null,
    billingState: state,
    settings,
  });
  if (decision.feeCents === 0) return "skipped_rule";

  try {
    await stripe.invoiceItems.create(
      {
        customer: idOf(inv.customer as string)!,
        invoice: inv.id!,
        amount: decision.feeCents,
        currency: inv.currency ?? "usd",
        description: CARD_FEE_DESCRIPTION,
        discountable: false,
        metadata: { [CARD_FEE_METADATA_KEY]: "1" },
      },
      { idempotencyKey: `bc-card-fee-${inv.id}` },
    );
  } catch (e) {
    if ((e as { type?: string }).type === "StripeInvalidRequestError") {
      return skip(inv.id!, "skipped_not_draft", (e as Error).message);
    }
    throw e;
  }
  await writeAudit({
    actorId: null,
    action: "card_fee_added",
    entity: "Invoice",
    entityId: inv.id!,
    after: { feeCents: decision.feeCents, baseCents: inv.subtotal - discounts },
  });
  return "added";
}

async function skip<T extends string>(invoiceId: string, result: T, why: string): Promise<T> {
  console.info(`[card-fee] ${invoiceId}: ${result} (${why})`);
  await writeAudit({ actorId: null, action: "card_fee_skipped", entity: "Invoice", entityId: invoiceId, after: { result, why } });
  return result;
}

/**
 * On invoice.paid: refund a portal-added fee if the invoice was not paid by a credit card or Stripe Link;
 * when a credit card or Link paid a subscription invoice that carried no fee (the client's saved method is a bank
 * account but they paid a late invoice by card on Stripe's page), charge the 3% afterwards to that same card.
 */
export async function reconcileCardFee(
  inv: Stripe.Invoice,
  paid: PaidMethod | null,
  stripe: Stripe,
): Promise<"refunded" | "charged_late" | "logged_uncollected" | "ok"> {
  if (!paid?.chargeId) return "ok";
  const lines = inv.lines?.data ?? [];
  const portalFee = lines.filter((l) => l.metadata?.[CARD_FEE_METADATA_KEY] === "1").reduce((n, l) => n + l.amount, 0);
  const anyFee = lines.some(isCardFeeLine);
  // A credit card, or Stripe Link (which hides what funds it, so every Link payment carries the fee).
  const paidByFeeMethod = (paid.type === "card" && paid.funding === "credit") || paid.type === "link";

  if (portalFee > 0 && !paidByFeeMethod) {
    const existing = await stripe.refunds.list({ charge: paid.chargeId, limit: 100 });
    if (existing.data.some((r) => r.metadata?.[REFUND_METADATA_KEY] === "1" && r.metadata?.invoice === inv.id)) return "ok";
    await stripe.refunds.create({
      charge: paid.chargeId,
      amount: portalFee,
      metadata: { [REFUND_METADATA_KEY]: "1", invoice: inv.id! },
    });
    await writeAudit({ actorId: null, action: "card_fee_refunded", entity: "Invoice", entityId: inv.id!, after: { feeCents: portalFee, paidWith: paid.type, funding: paid.funding } });
    return "refunded";
  }

  if (!anyFee && paidByFeeMethod && subscriptionIdOf(inv)) {
    return chargeLateFee(inv, paid, stripe);
  }
  return "ok";
}

/** A finalized invoice can't take a new line, so the fee is a separate charge (no invoice) to the card that paid. */
async function chargeLateFee(inv: Stripe.Invoice, paid: PaidMethod, stripe: Stripe): Promise<"charged_late" | "logged_uncollected"> {
  const uncollected = async (why: string) => {
    await writeAudit({ actorId: null, action: "card_fee_uncollected", entity: "Invoice", entityId: inv.id!, after: { totalCents: inv.total, why } });
    return "logged_uncollected" as const;
  };
  const settings = await getFeeSettings();
  const customerId = idOf(inv.customer as string);
  if (!customerId || !paid.paymentMethodId) return uncollected("no saved card to charge");
  const customer = (await stripe.customers.retrieve(customerId)) as Stripe.Customer;
  const discounts = (inv.total_discount_amounts ?? []).reduce((n, d) => n + d.amount, 0);
  const decision = decideCardFee({
    baseCents: inv.subtotal - discounts,
    paymentMethodType: paid.type,
    cardFunding: paid.type === "card" ? ((paid.funding ?? "unknown") as "credit") : null,
    billingState: customer.address?.state ?? null,
    settings,
  });
  if (decision.feeCents === 0) return uncollected(`fee not due (${decision.reason})`);
  try {
    await stripe.paymentIntents.create(
      {
        amount: decision.feeCents,
        currency: inv.currency ?? "usd",
        customer: customerId,
        payment_method: paid.paymentMethodId,
        off_session: true,
        confirm: true,
        description: `${CARD_FEE_DESCRIPTION} for invoice ${inv.number ?? inv.id}`,
        metadata: { [CARD_FEE_METADATA_KEY]: "1", bc_late_card_fee: "1", invoice: inv.id! },
      },
      { idempotencyKey: `bc-late-card-fee-${inv.id}` },
    );
  } catch (e) {
    return uncollected(`charge failed: ${(e as Error).message}`);
  }
  await writeAudit({
    actorId: null,
    action: "card_fee_added_late",
    entity: "Invoice",
    entityId: inv.id!,
    after: { feeCents: decision.feeCents, baseCents: inv.subtotal - discounts, paidWith: paid.type },
  });
  return "charged_late";
}
