import type Stripe from "stripe";
import { db } from "@/lib/db";
import { fmtDate } from "@/lib/format";
import { formatUsd } from "@/lib/money";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { baseUrl } from "@/notify/payments";
import { packageShareOf } from "@/stripe/handlers/refund";
import type { WebhookDeps } from "@/stripe/webhook";

const REASONS: Record<string, string> = {
  fraudulent: "the cardholder says they did not make the payment",
  unrecognized: "the cardholder does not recognise the payment",
  duplicate: "the cardholder says they were charged twice",
  subscription_canceled: "the cardholder says they cancelled the subscription",
  product_not_received: "the cardholder says they did not receive the service",
  product_unacceptable: "the cardholder says the service was not as described",
  credit_not_processed: "the cardholder says a refund was not processed",
  incorrect_account_details: "the bank says the account details were wrong",
  insufficient_funds: "the bank says there were not enough funds",
  bank_cannot_process: "the bank could not process the payment",
  debit_not_authorized: "the account holder says they did not authorise the debit",
  customer_initiated: "the customer asked their bank to reverse it",
  general: "a general dispute",
};
export const disputeReasonText = (reason: string) => REASONS[reason] ?? reason.replace(/_/g, " ");

const DISPUTE_URL = (id: string) => `https://dashboard.stripe.com/disputes/${id}`;

/**
 * charge.dispute.created / charge.dispute.closed. A chargeback pulls the money back out of Stripe at once.
 * - Always: the dispute is recorded and the Owners and the Super Admin are emailed (with the last day to respond).
 * - Lost: the lost amount counts like a refund. The invoice totals and reports drop it, and commission is clawed back
 *   for the package share, at most what was earned. Applied once, however many times the event arrives.
 * - Won: the money comes back; nothing changes except the record and an email.
 * Commission is not held while a dispute is open; it is only taken back if the dispute is lost.
 */
export async function onDispute(when: "created" | "closed", d: Stripe.Dispute, deps: WebhookDeps): Promise<void> {
  const chargeId = typeof d.charge === "string" ? d.charge : d.charge?.id ?? null;
  const stripeInvoiceId = deps.getInvoiceIdForDispute ? await deps.getInvoiceIdForDispute(d) : null;
  const inv = stripeInvoiceId ? await db.invoice.findUnique({ where: { stripeInvoiceId }, include: { client: true } }) : null;
  const dueBy = d.evidence_details?.due_by ? new Date(d.evidence_details.due_by * 1000) : null;
  const openedAt = new Date(d.created * 1000);
  const fields = { stripeChargeId: chargeId, stripeInvoiceId, invoiceId: inv?.id ?? null, clientId: inv?.clientId ?? null, amountCents: d.amount, reason: d.reason, status: d.status, dueBy };
  const row = await db.dispute.upsert({
    where: { stripeDisputeId: d.id },
    create: { stripeDisputeId: d.id, openedAt, closedAt: when === "closed" ? new Date() : null, ...fields },
    update: { ...fields, ...(when === "closed" ? { closedAt: new Date() } : {}) },
  });

  if (when === "closed" && d.status === "lost" && inv) {
    const packageCents = packageShareOf(inv, d.amount);
    // Commission first (idempotent by its key), so a failure here is retried by Stripe before anything is marked applied.
    await deps.onRefund?.(inv.id, { refundKey: `dispute:${d.id}`, refundCents: d.amount, packageCents });
    await db.$transaction(async (tx) => {
      const claimed = await tx.dispute.updateMany({ where: { id: row.id, lostAppliedAt: null }, data: { lostAppliedAt: new Date() } });
      if (claimed.count === 1) await tx.invoice.update({ where: { id: inv.id }, data: { disputeLostCents: { increment: d.amount }, refundedPackageCents: { increment: packageCents } } });
    });
  }

  const outcome = when === "created" ? "opened" : d.status === "won" ? "won" : d.status === "lost" ? "lost" : null;
  if (!outcome) return;
  const people = await db.user.findMany({ where: { role: { in: ["OWNER", "SUPER_ADMIN"] } }, select: { id: true, name: true, email: true } });
  const client = inv?.client;
  const t = templates.disputeAlert({
    outcome,
    clientName: client ? client.companyName || client.name : null,
    amount: formatUsd(d.amount),
    reasonText: disputeReasonText(d.reason),
    respondBy: dueBy && outcome === "opened" ? fmtDate(dueBy) : null,
    stripeUrl: DISPUTE_URL(d.id),
    clientUrl: client ? `${baseUrl()}/clients/${client.stripeSubscriptionId ?? client.id}` : null,
    commissionNote: outcome === "lost" ? (inv ? "Commission earned on this payment has been taken back for the package share." : "This payment was not linked to a portal invoice, so no commission was changed. Check it by hand.") : null,
  });
  for (const u of people) {
    await sendNotice({ key: `dispute-${outcome}:${d.id}:${u.id}`, kind: "dispute_alert", ...(client ? { clientId: client.id } : {}), to: { name: u.name, email: u.email }, email: { subject: t.subject, html: t.html }, staff: true });
  }
}
