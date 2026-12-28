import type Stripe from "stripe";
import { db } from "@/lib/db";
import { getStripe } from "@/stripe/client";
import { signLink, verifyLink, linkExpired, EXPIRED_LINK_MESSAGE } from "@/lib/links";
import { writeAudit } from "@/audit/log";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { idOf } from "@/stripe/lines";

const PURPOSE = "sub-payment";
export const SUB_METHOD_KIND = "SUBSCRIPTION_PAYMENT_UPDATE";
const GONE = "This link is no longer active. Please contact Book Clarity if you need help with a payment.";
const LIVE = new Set(["active", "past_due", "trialing", "unpaid"]);

export const isSubscriptionId = (s: string) => /^sub_[A-Za-z0-9]{8,}$/.test(s);

/**
 * A permanent link for ONE subscription (one company's account): the client saves a new card or bank account on a Stripe
 * page, and it becomes the payment method for that subscription only. Other accounts under the same Stripe customer,
 * and the customer's own default, are left alone. Keyed on the subscription so accounts with no client record work too.
 */
export const subscriptionMethodLink = (subscriptionId: string, baseUrl: string) => `${baseUrl}/pay/method/${signLink(PURPOSE, subscriptionId)}`;

/** Public: opens Stripe to save a new method (nothing is charged on that page). */
export async function startSubscriptionMethodUpdate(token: string, baseUrl: string, stripe: Stripe = getStripe()): Promise<{ url: string } | { error: string }> {
  const subId = verifyLink(PURPOSE, token);
  if (!subId && linkExpired(PURPOSE, token)) return { error: EXPIRED_LINK_MESSAGE };
  if (!subId || !isSubscriptionId(subId)) return { error: GONE };
  let sub: Stripe.Subscription;
  try {
    sub = await stripe.subscriptions.retrieve(subId);
  } catch {
    return { error: GONE };
  }
  const customer = idOf(sub.customer as string | { id: string });
  if (!LIVE.has(sub.status) || !customer) return { error: GONE };
  const meta = { kind: SUB_METHOD_KIND, subscriptionId: subId };
  const session = await stripe.checkout.sessions.create({
    mode: "setup",
    customer,
    currency: "usd",
    allowed_payment_method_types: ["card", "us_bank_account"],
    setup_intent_data: { metadata: meta },
    metadata: meta,
    success_url: `${baseUrl}/setup-complete?method=1`,
    cancel_url: `${baseUrl}/setup-complete?method=1&cancelled=1`,
  });
  return { url: session.url! };
}

const FEE_NAME = /credit card (processing )?fee|processing fee \(3%\)|card fee/i;
function hasFixedFee(item: Stripe.SubscriptionItem): boolean {
  const price = item.price;
  const product = typeof price.product === "string" ? null : (price.product as Stripe.Product | Stripe.DeletedProduct);
  return FEE_NAME.test(`${price.nickname ?? ""} ${product && "name" in product ? product.name : ""}`);
}

const describe = (pm: Stripe.PaymentMethod) =>
  pm.type === "us_bank_account" ? `a bank account ending ${pm.us_bank_account?.last4 ?? ""}`.trim() : pm.type === "card" ? `a ${pm.card?.brand ?? "card"} ending ${pm.card?.last4 ?? ""}`.trim() : "your new payment method";

/**
 * Webhook (setup_intent.succeeded, SUBSCRIPTION_PAYMENT_UPDATE): sets the saved method on that one subscription.
 * Refuses when the subscription is gone or belongs to a different customer than the one who saved the method.
 */
export async function onSubscriptionMethodSaved(si: Stripe.SetupIntent, stripe: Stripe = getStripe()): Promise<void> {
  const subId = si.metadata?.subscriptionId;
  if (!subId || !isSubscriptionId(subId)) return;
  const full = await stripe.setupIntents.retrieve(si.id, { expand: ["payment_method"] });
  const pm = full.payment_method as Stripe.PaymentMethod | null;
  if (!pm || typeof pm === "string") return;
  const sub = await stripe.subscriptions.retrieve(subId, { expand: ["items.data.price.product"] });
  const client = await db.client.findUnique({ where: { stripeSubscriptionId: subId } });
  const audit = (action: string, after: Record<string, unknown>) => writeAudit({ actorId: null, action, entity: client ? "Client" : "Subscription", entityId: client?.id ?? subId, after: { subscriptionId: subId, ...after } });

  if (!LIVE.has(sub.status)) return void (await audit("subscription_method_update_skipped", { reason: `subscription is ${sub.status}` }));
  if (idOf(sub.customer as string | { id: string }) !== idOf(full.customer as string | { id: string } | null)) {
    return void (await audit("subscription_method_update_skipped", { reason: "customer mismatch" }));
  }
  const current = typeof sub.default_payment_method === "string" ? sub.default_payment_method : sub.default_payment_method?.id;
  if (current !== pm.id) await stripe.subscriptions.update(subId, { default_payment_method: pm.id }, { idempotencyKey: `bc-submethod-${si.id}` });
  const check = await stripe.subscriptions.retrieve(subId);
  const now = typeof check.default_payment_method === "string" ? check.default_payment_method : check.default_payment_method?.id;
  if (now !== pm.id) return void (await audit("subscription_method_update_needs_review", { method: pm.type, reason: "Stripe did not keep the new method on the subscription (a schedule may control it)" }));
  await audit("subscription_method_updated", { method: pm.type, previous: current ?? null });
  // A fixed "3% Credit Card Fee" line on the subscription is not removed by the portal. A bank account normally pays no fee.
  if (pm.type === "us_bank_account" && sub.items.data.some(hasFixedFee)) {
    await audit("subscription_fixed_fee_review", { reason: "now pays by bank account but the subscription still carries a fixed card-fee line" });
  }

  if (!client) return;
  const t = templates.paymentMethodUpdated({ name: client.name, company: client.companyName ?? "", method: describe(pm), emailed: check.collection_method === "send_invoice" });
  await sendNotice({
    key: `sub-method-saved:${si.id}`,
    kind: "payment_method_updated",
    clientId: client.id,
    to: { name: client.name, email: client.email, phone: client.phone, ghlContactId: client.ghlContactId },
    email: { subject: t.subject, html: t.html },
    sms: t.sms,
  });
}
