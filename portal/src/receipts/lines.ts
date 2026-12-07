import { formatUsd } from "@/lib/money";
import { fmtDate } from "@/lib/format";

/** Pure receipt maths and wording (no database, no Stripe). */
export type ReceiptLine = { label: string; detail?: string; cents: number };

export type LineInput = {
  /** What the client paid, in cents. */
  paidCents: number;
  /** The package name ("Essentials"), when known. */
  packageName: string | null;
  kind: "SUBSCRIPTION" | "ONBOARDING" | "OTHER";
  onboardingCents: number;
  cardFeeCents: number;
  /** False when the fee was refunded (debit card or bank payment): it isn't on the receipt and isn't in paidCents. */
  feeCharged: boolean;
  taxCents: number;
  periodLabel: string | null;
};

/** Line items that add up to exactly what was paid. */
export function receiptLines(i: LineInput): { description: string; lines: ReceiptLine[] } {
  const fee = i.feeCharged ? Math.max(0, i.cardFeeCents) : 0;
  const onboarding = Math.max(0, i.onboardingCents);
  const tax = Math.max(0, i.taxCents);
  const main = i.paidCents - fee - onboarding - tax;
  const lines: ReceiptLine[] = [];
  const pkg = i.packageName ? `Monthly package: ${i.packageName}` : "Monthly package";
  if (i.kind === "ONBOARDING") {
    lines.push({ label: "Onboarding fee", cents: main + onboarding });
  } else {
    if (main !== 0) lines.push({ label: i.kind === "SUBSCRIPTION" ? pkg : "Payment", ...(i.kind === "SUBSCRIPTION" && i.periodLabel ? { detail: i.periodLabel } : {}), cents: main });
    if (onboarding > 0) lines.push({ label: "Onboarding fee", cents: onboarding });
  }
  if (fee > 0) lines.push({ label: "Credit card fee (3%)", cents: fee });
  if (tax > 0) lines.push({ label: "Tax", cents: tax });
  const description = i.kind === "ONBOARDING" ? "Onboarding fee" : i.kind === "SUBSCRIPTION" ? pkg : "Payment";
  return { description, lines };
}

/** "Visa ending 4242", "Credit card", "Bank account"... */
export function methodLabel(i: { type: string | null; funding: string | null; brand?: string | null; last4?: string | null; outsideMethod?: string | null }): string {
  if (i.type === "outside") return i.outsideMethod ? `${i.outsideMethod} (paid outside the portal)` : "Paid outside the portal";
  const ending = i.last4 ? ` ending ${i.last4}` : "";
  if (i.type === "card") {
    const brand = i.brand ? i.brand[0].toUpperCase() + i.brand.slice(1) : null;
    const kind = i.funding === "debit" ? "Debit card" : i.funding === "credit" ? "Credit card" : "Card";
    return brand ? `${brand}${ending}` : `${kind}${ending}`;
  }
  if (i.type === "us_bank_account") return `Bank account${ending}`;
  if (i.type === "customer_balance") return "Bank transfer";
  if (i.type === "link") return "Stripe Link";
  return "Card or bank";
}

/** Credit cards and Stripe Link carry the 3% fee; debit and bank payments have it refunded. Outside payments, and ones where the method isn't known, are as billed. */
export const feeIsCharged = (type: string | null, funding: string | null): boolean => type === null || type === "outside" || type === "link" || (type === "card" && funding === "credit");

export const fileSafe = (s: string) => s.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();

/** The next-payment sentence on the email and the PDF, or null. */
export function nextPaymentText(r: { nextChargeOn: Date | null; nextChargeCents: number | null; nextIsFirstBill: boolean }): string | null {
  if (!r.nextChargeOn) return null;
  const amount = r.nextChargeCents ? ` of ${formatUsd(r.nextChargeCents)}` : "";
  return r.nextIsFirstBill ? `Your monthly billing${amount} starts ${fmtDate(r.nextChargeOn)}.` : `Your next payment${amount} is scheduled for ${fmtDate(r.nextChargeOn)}.`;
}

