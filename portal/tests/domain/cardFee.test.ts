import { describe, expect, it } from "vitest";
import { decideCardFee, feeMethodType, type FeeSettings } from "@/domain/cardFee";

const s: FeeSettings = { enabled: true, rateBasisPoints: 300, excludedStates: ["CT"] };
const credit = { baseCents: 80000, paymentMethodType: "card" as const, cardFunding: "credit" as const, billingState: "TX", settings: s };

describe("decideCardFee", () => {
  it("charges 3% on a credit card", () => {
    expect(decideCardFee(credit)).toEqual({ feeCents: 2400, reason: "credit_card" });
  });
  it("charges 3% on Stripe Link too, whatever funds it (Link doesn't say), except in excluded states", () => {
    const link = { ...credit, paymentMethodType: "link" as const, cardFunding: null };
    expect(decideCardFee(link)).toEqual({ feeCents: 2400, reason: "link" });
    expect(decideCardFee({ ...link, billingState: "CT" })).toEqual({ feeCents: 0, reason: "state_excluded" });
  });
  it.each(["debit", "prepaid", "unknown"] as const)("never charges a %s card", (cardFunding) => {
    expect(decideCardFee({ ...credit, cardFunding })).toEqual({ feeCents: 0, reason: "not_credit" });
  });
  it("never charges ACH", () => {
    expect(decideCardFee({ ...credit, paymentMethodType: "us_bank_account", cardFunding: null })).toEqual({ feeCents: 0, reason: "not_credit" });
  });
  it("no payment method → no fee", () => {
    expect(decideCardFee({ ...credit, paymentMethodType: null, cardFunding: null })).toEqual({ feeCents: 0, reason: "no_method" });
  });
  it("card with unknown funding (null) → no fee", () => {
    expect(decideCardFee({ ...credit, cardFunding: null })).toEqual({ feeCents: 0, reason: "not_credit" });
  });
  it("excluded state → no fee, case-insensitive", () => {
    expect(decideCardFee({ ...credit, billingState: "ct" })).toEqual({ feeCents: 0, reason: "state_excluded" });
  });
  it("disabled → no fee", () => {
    expect(decideCardFee({ ...credit, settings: { ...s, enabled: false } })).toEqual({ feeCents: 0, reason: "disabled" });
  });
  it("rate above the 3% cap throws", () => {
    expect(() => decideCardFee({ ...credit, settings: { ...s, rateBasisPoints: 450 } })).toThrow(RangeError);
  });
  it("zero or negative base → no fee", () => {
    expect(decideCardFee({ ...credit, baseCents: 0 }).feeCents).toBe(0);
    expect(decideCardFee({ ...credit, baseCents: -500 }).feeCents).toBe(0);
  });
});

describe("feeMethodType", () => {
  it("reads Stripe Link whether it arrives as type link or as a card with the Link brand or wallet", () => {
    expect(feeMethodType("link")).toBe("link");
    expect(feeMethodType("card", { brand: "link", wallet: { type: "link" } })).toBe("link");
    expect(feeMethodType("card", { brand: "visa", wallet: { type: "link" } })).toBe("link");
    expect(feeMethodType("card", { brand: "link" })).toBe("link");
  });
  it("leaves real cards, bank accounts and no method alone", () => {
    expect(feeMethodType("card", { brand: "visa", wallet: null })).toBe("card");
    expect(feeMethodType("card", { brand: "visa", wallet: { type: "apple_pay" } })).toBe("card");
    expect(feeMethodType("us_bank_account")).toBe("us_bank_account");
    expect(feeMethodType(undefined)).toBeNull();
  });
});
