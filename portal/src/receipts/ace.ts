import type Stripe from "stripe";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { formatUsd } from "@/lib/money";
import { fileReceiptToDrive } from "@/receipts/drive";
import { receiptLink } from "@/receipts/issue";
import { methodLabel, type ReceiptLine } from "@/receipts/lines";

export type BatchReceiptContext = {
  /** The Stripe invoice ACE paid: gives the invoice number and link. */
  stripeInvoice?: Stripe.Invoice;
  /** How it was paid, when Stripe told us (`label` is e.g. "Bank account ending 6789"). */
  paid?: { type: string; label?: string | null } | null;
  /** Email ACE's billing contact. False for past payments: those only go to Drive. */
  sendEmail: boolean;
  /** File it in Drive right away (default). Off for the bulk catch-up. */
  fileNow?: boolean;
};

async function aceContactEmail(): Promise<string | null> {
  const row = await db.setting.findUnique({ where: { key: "ace" } });
  return (row?.value as { contactEmail?: string } | null)?.contactEmail ?? null;
}

/**
 * Creates the receipt for a paid ACE batch (once), files it in Drive under ACE's folder and, for payments made
 * from now on, emails ACE's billing contact. Safe to call again for the same batch: nothing is duplicated.
 */
export async function issueBatchReceipt(batchId: string, ctx: BatchReceiptContext): Promise<"created" | "exists" | "skipped"> {
  const batch = await db.aceBatch.findUnique({ where: { id: batchId }, include: { receipt: true } });
  if (!batch || !batch.paidAt) return "skipped";
  let receipt = batch.receipt;
  let outcome: "created" | "exists" = "exists";
  if (!receipt) {
    const [lines, packages] = await Promise.all([db.aceBatchLine.findMany({ where: { batchId }, orderBy: { id: "asc" } }), db.package.findMany({ select: { id: true, name: true } })]);
    const name = new Map(packages.map((p) => [p.id, p.name]));
    const items: ReceiptLine[] = lines.map((l) => ({ label: `${l.quantity} × ${name.get(l.packageId) ?? "Package"}`, detail: "6 months of bookkeeping + onboarding", cents: l.quantity * l.unitPriceCents }));
    if (batch.cardFeeCents > 0) items.push({ label: "Credit card fee (3%)", cents: batch.cardFeeCents });
    const amountCents = items.reduce((n, l) => n + l.cents, 0);
    if (amountCents <= 0) return "skipped";
    const outside = batch.paidVia === "OUT_OF_BAND";
    const paidWith = ctx.paid?.label ?? methodLabel({ type: outside ? "outside" : ctx.paid?.type ?? batch.paymentMethod, funding: null, outsideMethod: batch.paymentMethod });
    try {
      receipt = await db.receipt.create({
        data: {
          batchId,
          paidOn: batch.paidAt,
          amountCents,
          paidWith,
          invoiceNumber: ctx.stripeInvoice?.number ?? null,
          hostedInvoiceUrl: ctx.stripeInvoice?.hosted_invoice_url ?? null,
          description: "ACE package purchase",
          lines: items as unknown as Prisma.InputJsonValue,
        },
      });
      outcome = "created";
    } catch (e) {
      // Two webhooks at once: the other one made it.
      receipt = await db.receipt.findUnique({ where: { batchId } });
      if (!receipt) throw e;
    }
  }

  if (ctx.sendEmail && outcome === "created") {
    const t = templates.paymentReceipt({
      name: "ACE",
      amount: formatUsd(receipt.amountCents),
      paidOn: receipt.paidOn,
      paidWith: receipt.paidWith,
      invoiceNumber: receipt.invoiceNumber,
      lines: receipt.lines as unknown as ReceiptLine[],
      nextChargeOn: null,
      nextChargeCents: null,
      nextIsFirstBill: false,
      downloadUrl: receiptLink(receipt.id),
      invoiceUrl: receipt.hostedInvoiceUrl,
    });
    await sendNotice({ key: `receipt:batch:${batchId}`, kind: "payment_receipt", to: { name: "ACE", email: await aceContactEmail() }, email: { subject: t.subject, html: t.html } });
  }
  if (ctx.fileNow !== false) await fileReceiptToDrive(receipt.id).catch((e) => console.error(`[receipts] ${receipt!.id}:`, (e as Error).message));
  return outcome;
}
