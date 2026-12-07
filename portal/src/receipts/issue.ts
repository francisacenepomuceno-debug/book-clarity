import type Stripe from "stripe";
import type { Invoice, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { baseUrl } from "@/notify/payments";
import { signLink } from "@/lib/links";
import { formatUsd } from "@/lib/money";
import { fileReceiptToDrive } from "@/receipts/drive";
import { feeIsCharged, methodLabel, receiptLines, type ReceiptLine } from "@/receipts/lines";

const DAY = 86400_000;
const PURPOSE = "receipt";
export const receiptLink = (receiptId: string, base: string = baseUrl()) => `${base}/receipt/${signLink(PURPOSE, receiptId)}`;

const addMonth = (d: Date) => {
  const x = new Date(d);
  x.setUTCMonth(x.getUTCMonth() + 1);
  return x;
};
const day = (d: Date) => d.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const dayYear = (d: Date) => d.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const period = (start: Date, endExclusive: Date) => `${day(start)} – ${dayYear(new Date(endExclusive.getTime() - DAY))}`;

export type IssueContext = {
  /** The Stripe invoice from the webhook: gives the invoice number, link, service period and card details. */
  stripeInvoice?: Stripe.Invoice;
  /** How it was paid. `label` is e.g. "Visa ending 4242" when known. */
  paid?: { type: string; funding: string | null; label?: string | null } | null;
  /** The 3% fee was refunded just now (debit or bank payment). */
  feeRefunded?: boolean;
  /** Email the client. False when filing past payments: they only go to Drive. */
  sendEmail: boolean;
  /** File it in Drive right away (default). Off for the bulk catch-up, which files in small batches. */
  fileNow?: boolean;
};

async function packageNameOf(inv: Invoice, clientPackageId: string | null): Promise<string | null> {
  const sub = inv.stripeSubscriptionId ? await db.clientSubscription.findFirst({ where: { stripeSubscriptionId: inv.stripeSubscriptionId }, select: { packageId: true } }) : null;
  const id = sub?.packageId ?? clientPackageId;
  return id ? (await db.package.findUnique({ where: { id }, select: { name: true } }))?.name ?? null : null;
}

/**
 * Creates the receipt for a paid invoice (once), files it in Google Drive, and, for payments made from now on,
 * emails the client. Safe to call again for the same invoice: nothing is duplicated.
 */
export async function issueReceipt(invoiceId: string, ctx: IssueContext): Promise<"created" | "exists" | "skipped"> {
  const inv = await db.invoice.findUnique({ where: { id: invoiceId }, include: { client: true, receipt: true } });
  if (!inv || !inv.client || inv.status !== "paid" || inv.amountPaidCents <= 0) return "skipped";
  let receipt = inv.receipt;
  let outcome: "created" | "exists" = "exists";
  if (!receipt) {
    // Marked "paid out of band" in Stripe: the webhook can arrive before the portal records the method.
    const oob = !!(ctx.stripeInvoice as { paid_out_of_band?: boolean } | undefined)?.paid_out_of_band;
    const type = ctx.paid?.type ?? inv.paymentMethodType ?? (oob ? "outside" : null);
    const funding = ctx.paid?.funding ?? inv.cardFunding;
    const feeCharged = ctx.feeRefunded ? false : feeIsCharged(type, funding);
    const paidCents = inv.amountPaidCents - (feeCharged ? 0 : inv.cardFeeCents);
    const si = ctx.stripeInvoice;
    const lineItems = si?.lines?.data ?? [];
    const starts = lineItems.map((l) => (l as { period?: { start?: number } }).period?.start).filter((s): s is number => !!s);
    const ends = lineItems.map((l) => (l as { period?: { end?: number } }).period?.end).filter((s): s is number => !!s);
    const start = starts.length ? new Date(Math.max(...starts) * 1000) : inv.billedAt;
    const end = ends.length ? new Date(Math.max(...ends) * 1000) : addMonth(inv.billedAt);
    const periodLabel = inv.kind === "SUBSCRIPTION" ? period(start, end) : null;
    const pkg = await packageNameOf(inv, inv.client.packageId);
    const { description, lines } = receiptLines({ paidCents, packageName: pkg, kind: inv.kind === "SUBSCRIPTION" || inv.kind === "ONBOARDING" ? inv.kind : "OTHER", onboardingCents: inv.kind === "ONBOARDING" ? 0 : inv.onboardingCents, cardFeeCents: inv.cardFeeCents, feeCharged, taxCents: inv.taxCents, periodLabel });
    // What the next bill will be: the monthly package (and fee, if this payment carried one).
    let nextChargeOn: Date | null = null;
    let nextChargeCents: number | null = null;
    let nextIsFirstBill = false;
    if (inv.kind === "SUBSCRIPTION") {
      nextChargeOn = end;
      nextChargeCents = lines.filter((l) => l.label !== "Onboarding fee" && l.label !== "Tax").reduce((n, l) => n + l.cents, 0) || null;
    } else if (inv.kind === "ONBOARDING") {
      const o = await db.onboarding.findUnique({ where: { clientId: inv.client.id }, select: { monthlyCents: true } });
      nextChargeOn = new Date((inv.paidAt ?? new Date()).getTime() + 14 * DAY);
      nextChargeCents = o?.monthlyCents ?? null;
      nextIsFirstBill = true;
    }
    try {
      receipt = await db.receipt.create({
        data: {
          invoiceId: inv.id,
          clientId: inv.client.id,
          paidOn: inv.paidAt ?? inv.paidOutsideAt ?? new Date(),
          amountCents: paidCents,
          paidWith: ctx.paid?.label ?? methodLabel({ type, funding, outsideMethod: inv.outsideMethod }),
          invoiceNumber: si?.number ?? null,
          hostedInvoiceUrl: si?.hosted_invoice_url ?? null,
          description,
          periodLabel,
          lines: lines as unknown as Prisma.InputJsonValue,
          nextChargeOn,
          nextChargeCents,
          nextIsFirstBill,
        },
      });
      outcome = "created";
    } catch (e) {
      // Two webhooks at once: the other one made it.
      receipt = await db.receipt.findUnique({ where: { invoiceId: inv.id } });
      if (!receipt) throw e;
    }
  }

  if (ctx.sendEmail && outcome === "created") {
    const c = inv.client;
    const t = templates.paymentReceipt({
      name: c.name,
      amount: formatUsd(receipt.amountCents),
      paidOn: receipt.paidOn,
      paidWith: receipt.paidWith,
      invoiceNumber: receipt.invoiceNumber,
      lines: receipt.lines as unknown as ReceiptLine[],
      nextChargeOn: receipt.nextChargeOn,
      nextChargeCents: receipt.nextChargeCents,
      nextIsFirstBill: receipt.nextIsFirstBill,
      downloadUrl: receiptLink(receipt.id),
      invoiceUrl: receipt.hostedInvoiceUrl,
    });
    await sendNotice({ key: `receipt:${inv.id}`, kind: "payment_receipt", clientId: c.id, to: { name: c.name, email: c.email, phone: c.phone, ghlContactId: c.ghlContactId }, email: { subject: t.subject, html: t.html } });
  }
  // Records are kept even when Drive isn't set up or is down: the daily job files them later.
  if (ctx.fileNow !== false) await fileReceiptToDrive(receipt.id).catch((e) => console.error(`[receipts] ${receipt!.id}:`, (e as Error).message));
  return outcome === "created" ? "created" : "exists";
}

/** Creates (and files in Drive) receipts for paid invoices and ACE batches that have none. No emails. Returns how many were created. */
export async function backfillReceipts(limit = 500): Promise<number> {
  const rows = await db.invoice.findMany({ where: { status: "paid", amountPaidCents: { gt: 0 }, clientId: { not: null }, receipt: { is: null } }, orderBy: { paidAt: "asc" }, take: limit, select: { id: true } });
  let n = 0;
  for (const r of rows) {
    const out = await issueReceipt(r.id, { sendEmail: false, fileNow: false }).catch(() => "skipped" as const);
    if (out === "created") n++;
  }
  // ACE's paid batches have no client or invoice row: their receipts are made the same way.
  const batches = await db.aceBatch.findMany({ where: { paidAt: { not: null }, receipt: { is: null } }, orderBy: { paidAt: "asc" }, take: limit, select: { id: true } });
  for (const b of batches) {
    const { issueBatchReceipt } = await import("@/receipts/ace");
    const out = await issueBatchReceipt(b.id, { sendEmail: false, fileNow: false }).catch(() => "skipped" as const);
    if (out === "created") n++;
  }
  return n;
}
