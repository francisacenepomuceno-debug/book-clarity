import type Stripe from "stripe";
import { db } from "@/lib/db";
import { getStripe } from "@/stripe/client";
import { signLink, verifyLink, linkExpired, EXPIRED_LINK_MESSAGE } from "@/lib/links";
import { writeAudit } from "@/audit/log";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { formatUsd } from "@/lib/money";
import { idOf } from "@/stripe/lines";

const PURPOSE = "retry-payment";
const KIND = "RETRY_PAYMENT_SETUP";
const GONE = "This link is no longer active. Please contact Book Clarity if you need help with a payment.";

/** The link in failed-payment emails: pays the unpaid invoice with a new payment method, which then becomes their autopay method. */
export const retryPaymentLink = (invoiceRowId: string, baseUrl: string) => `${baseUrl}/pay/retry/${signLink(PURPOSE, invoiceRowId)}`;

/** Public: opens Stripe to save a new bank account or card (nothing is charged on that page). */
export async function startRetryPayment(token: string, baseUrl: string, stripe: Stripe = getStripe()): Promise<{ url: string } | { error: string }> {
  const rowId = verifyLink(PURPOSE, token);
  if (!rowId && linkExpired(PURPOSE, token)) return { error: EXPIRED_LINK_MESSAGE };
  const inv = rowId ? await db.invoice.findUnique({ where: { id: rowId }, include: { client: true } }) : null;
  if (!inv?.client || inv.kind !== "SUBSCRIPTION") return { error: GONE };
  if (inv.status === "paid") return { error: "This invoice has already been paid. Thank you!" };
  if (inv.status !== "open") return { error: GONE };
  const client = inv.client;
  if ((client.endedAt && client.endedAt <= new Date()) || !client.stripeCustomerId) return { error: GONE };
  const meta = { kind: KIND, invoiceRowId: inv.id, clientId: client.id };
  const session = await stripe.checkout.sessions.create({
    mode: "setup",
    customer: client.stripeCustomerId,
    currency: "usd",
    allowed_payment_method_types: ["card", "us_bank_account"],
    setup_intent_data: { metadata: meta },
    metadata: meta,
    success_url: `${baseUrl}/setup-complete?retry=1`,
    cancel_url: `${baseUrl}/setup-complete?retry=1&cancelled=1`,
  });
  return { url: session.url! };
}

/**
 * Webhook (setup_intent.succeeded, RETRY_PAYMENT_SETUP): the client saved a new method after a failed payment.
 * It becomes the customer's and the subscriptions' autopay method, then the unpaid invoice is billed with it.
 */
export async function onRetrySetupSucceeded(si: Stripe.SetupIntent, stripe: Stripe = getStripe()): Promise<void> {
  const rowId = si.metadata?.invoiceRowId;
  if (!rowId) return;
  const row = await db.invoice.findUnique({ where: { id: rowId }, include: { client: true } });
  if (!row?.client) return;
  const full = await stripe.setupIntents.retrieve(si.id, { expand: ["payment_method"] });
  const pm = full.payment_method as Stripe.PaymentMethod | null;
  if (!pm || typeof pm === "string") return;
  const customer = row.client.stripeCustomerId ?? idOf(full.customer as string);
  if (!customer) return;

  // Autopay from now on: the customer and each of their subscriptions use the new method.
  await stripe.customers.update(customer, { invoice_settings: { default_payment_method: pm.id } });
  const subs = await stripe.subscriptions.list({ customer, limit: 20 });
  for (const s of subs.data) {
    const current = typeof s.default_payment_method === "string" ? s.default_payment_method : s.default_payment_method?.id;
    if (current !== pm.id) await stripe.subscriptions.update(s.id, { default_payment_method: pm.id });
  }
  await writeAudit({ actorId: null, action: "payment_method_replaced_after_failure", entity: "Client", entityId: row.client.id, after: { invoiceId: row.stripeInvoiceId, method: pm.type } });

  // Bill the unpaid invoice with it (unless it was settled meanwhile).
  const open = await stripe.invoices.retrieve(row.stripeInvoiceId);
  let outcome: "paid" | "processing" | "declined" | "settled" = "settled";
  if (open.status === "open") {
    try {
      const paid = await stripe.invoices.pay(open.id!, { payment_method: pm.id }, { idempotencyKey: `bc-retry-pay-${si.id}` });
      outcome = paid.status === "paid" ? "paid" : "processing";
    } catch (e) {
      outcome = "declined";
      await writeAudit({ actorId: null, action: "retry_payment_declined", entity: "Client", entityId: row.client.id, after: { message: (e as Error).message } });
    }
  }
  const t = templates.paymentMethodReplaced({
    name: row.client.name,
    amount: formatUsd(row.totalCents - row.amountPaidCents),
    outcome,
    retryUrl: retryPaymentLink(row.id, process.env.PORTAL_BASE_URL ?? "http://localhost:3000"),
  });
  await sendNotice({
    key: `retry-method-saved:${si.id}`,
    kind: "payment_method_replaced",
    clientId: row.client.id,
    to: { name: row.client.name, email: row.client.email, phone: row.client.phone, ghlContactId: row.client.ghlContactId },
    email: { subject: t.subject, html: t.html },
    sms: t.sms,
  });
}
