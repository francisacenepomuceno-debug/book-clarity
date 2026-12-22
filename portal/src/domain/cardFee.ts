import { percentOfCents } from "@/lib/money";

export const MAX_CARD_FEE_BASIS_POINTS = 300; // 3% legal/network cap (spec §7.3)
export const CARD_FEE_DESCRIPTION = "Credit card / Link processing fee (3%)";

export type FeeSettings = { enabled: boolean; rateBasisPoints: number; excludedStates: string[] };
export const DEFAULT_FEE_SETTINGS: FeeSettings = { enabled: true, rateBasisPoints: 300, excludedStates: [] };

/**
 * Stripe Link often reaches us as a "card" whose brand or wallet is "link" (funding "unknown", whatever really funds it),
 * not as a payment method of type "link". Both are Link for the fee.
 */
export function feeMethodType(type: string | null | undefined, card?: { brand?: string | null; wallet?: { type?: string | null } | null } | null): string | null {
  if (type === "card" && (card?.brand === "link" || card?.wallet?.type === "link")) return "link";
  return type ?? null;
}

export type FeeDecision = {
  feeCents: number;
  reason: "credit_card" | "link" | "not_credit" | "no_method" | "state_excluded" | "disabled";
};

/**
 * Pure rule: 3% on credit cards and on Stripe Link (owner, 2026-11-30). Link hides which card or account funds
 * it, so every Link payer is charged. Never debit, prepaid or unknown-funding cards, or ACH.
 */
export function decideCardFee(i: {
  baseCents: number;
  /** Stripe payment method type ("card", "us_bank_account", "link", …) or null when none. */
  paymentMethodType: string | null;
  cardFunding: "credit" | "debit" | "prepaid" | "unknown" | null;
  billingState: string | null;
  settings: FeeSettings;
}): FeeDecision {
  if (i.settings.rateBasisPoints > MAX_CARD_FEE_BASIS_POINTS || i.settings.rateBasisPoints < 0) {
    throw new RangeError(`Card fee rate ${i.settings.rateBasisPoints}bp is outside 0–${MAX_CARD_FEE_BASIS_POINTS}bp`);
  }
  if (!i.settings.enabled) return { feeCents: 0, reason: "disabled" };
  if (i.paymentMethodType === null) return { feeCents: 0, reason: "no_method" };
  const isLink = i.paymentMethodType === "link";
  if (!isLink && (i.paymentMethodType !== "card" || i.cardFunding !== "credit")) return { feeCents: 0, reason: "not_credit" };
  const state = i.billingState?.trim().toUpperCase();
  if (state && i.settings.excludedStates.some((s) => s.toUpperCase() === state)) {
    return { feeCents: 0, reason: "state_excluded" };
  }
  return { feeCents: Math.max(0, percentOfCents(Math.max(0, i.baseCents), i.settings.rateBasisPoints)), reason: isLink ? "link" : "credit_card" };
}
