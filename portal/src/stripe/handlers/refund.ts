import type Stripe from "stripe";
import { db } from "@/lib/db";
import { packagePaidCents } from "@/domain/commission";
import type { WebhookDeps } from "@/stripe/webhook";

export type RefundInfo = { refundKey: string; refundCents: number; packageCents: number };

/** The part of `cents` handed back (a refund or a lost chargeback) that came out of the package amount, never more than was paid for it. */
export function packageShareOf(inv: Parameters<typeof packagePaidCents>[0], cents: number): number {
  const pkg = packagePaidCents({ ...inv, refundedPackageCents: 0 });
  const share = inv.amountPaidCents > 0 ? Math.floor((cents * pkg * 2 + inv.amountPaidCents) / (2 * inv.amountPaidCents)) : 0;
  return Math.min(share, pkg);
}

/**
 * charge.refunded: keep the invoice's refunded total current and report each refund once.
 * Package share = the retro-discount amount from our own refund metadata, otherwise proportional to what was paid.
 */
export async function onChargeRefunded(charge: Stripe.Charge, deps: WebhookDeps): Promise<void> {
  const stripeInvoiceId = deps.getInvoiceIdForCharge ? await deps.getInvoiceIdForCharge(charge) : null;
  if (!stripeInvoiceId) return;
  const inv = await db.invoice.findUnique({ where: { stripeInvoiceId } });
  if (!inv) return;

  // Stripe's event leaves the refund list off (API versions since 2022-11-15), so ask Stripe for it; without it nothing
  // would be recorded and the commission would never be taken back.
  const refunds = charge.refunds?.data ?? (await deps.listRefunds?.(charge)) ?? [];
  const fresh = refunds.filter((r) => !inv.seenRefundIds.includes(r.id));
  // Share is measured against the package paid before any refunds.
  const pkg = packagePaidCents({ ...inv, refundedPackageCents: 0 });

  await db.invoice.update({ where: { id: inv.id }, data: { refundedCents: charge.amount_refunded } });

  for (const r of fresh) {
    const retro = r.metadata?.bc_retro_discount === "1" ? Number(r.metadata.discountCents) : NaN;
    // A refund of just the card fee (the portal's own, when a card-fee bill was paid another way) is not package money.
    // "Refund without the card fee" from the client page states the package amount it returns.
    const stated = r.metadata?.bc_package_cents ? Number(r.metadata.bc_package_cents) : NaN;
    const share = r.metadata?.bc_card_fee_refund === "1"
      ? 0
      : Number.isFinite(stated) && stated >= 0
      ? stated
      : Number.isFinite(retro)
      ? retro
      : inv.amountPaidCents > 0
        ? Math.floor((r.amount * pkg * 2 + inv.amountPaidCents) / (2 * inv.amountPaidCents))
        : 0;
    const packageCents = Math.min(share, pkg);
    // Report first; mark seen only after the clawback succeeded, so a failure is retried by Stripe.
    await deps.onRefund?.(inv.id, { refundKey: r.id, refundCents: r.amount, packageCents });
    // Counted once even if two events for the same refund run together: only the one that marks it seen adds the share.
    await db.invoice.updateMany({
      where: { id: inv.id, NOT: { seenRefundIds: { has: r.id } } },
      data: { seenRefundIds: { push: r.id }, refundedPackageCents: { increment: packageCents } },
    });
  }
}
