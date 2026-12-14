import { db } from "@/lib/db";
import { packagePaidCents, splitAt } from "@/domain/commission";
import { percentOfCents } from "@/lib/money";

export type PendingPayment = {
  invoiceId: string;
  clientName: string;
  href: string;
  kind: string;
  method: string | null;
  totalCents: number;
  since: Date;
  /** Commission that lands once the payment clears (before the 12-month window check), per person. */
  holding: { name: string; amountCents: number }[];
};

function methodLabel(type: string | null): string {
  if (type === "us_bank_account") return "ACH";
  if (type === "card") return "Card";
  return type ?? "Bank (ACH)";
}

/**
 * Payments Stripe has marked "processing" (mostly ACH bank debits that take days to clear): billed, not yet paid,
 * not failed. Commission is earned only when they clear, so these are the commissions on hold.
 */
export async function pendingPayments(): Promise<PendingPayment[]> {
  const invoices = await db.invoice.findMany({
    where: { processingSince: { not: null }, status: { notIn: ["paid", "void", "draft"] }, clientId: { not: null } },
    include: { client: true },
    orderBy: { processingSince: "asc" },
  });
  const shares = await db.commissionShare.findMany({ where: { clientId: { in: invoices.map((i) => i.clientId!) } } });
  const execs = new Map((await db.executive.findMany()).map((e) => [e.id, e]));
  return invoices.map((i) => {
    const c = i.client!;
    const base = packagePaidCents({ amountPaidCents: i.totalCents, cardFeeCents: i.cardFeeCents, onboardingCents: i.onboardingCents, taxCents: i.taxCents });
    const split = i.kind === "SUBSCRIPTION" && !i.backfilled ? splitAt(shares.filter((x) => x.clientId === c.id), i.processingSince!) : [];
    return {
      invoiceId: i.id,
      clientName: c.companyName || c.name,
      href: `/clients/${c.stripeSubscriptionId ?? c.id}`,
      kind: i.kind,
      method: methodLabel(i.paymentMethodType),
      totalCents: i.totalCents,
      since: i.processingSince!,
      holding: split
        .filter((s) => execs.get(s.executiveId)?.active !== false && !(execs.get(s.executiveId)?.kind === "AFFILIATE" && c.type === "ACE"))
        .map((s) => ({ name: execs.get(s.executiveId)?.name ?? "Unknown", amountCents: percentOfCents(base, s.rateBp) })),
    };
  });
}
