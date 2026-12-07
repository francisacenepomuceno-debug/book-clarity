import { describe, expect, it } from "vitest";
import { feeIsCharged, methodLabel, nextPaymentText, receiptLines } from "@/receipts/lines";
import { receiptPdf } from "@/receipts/pdf";

const base = { packageName: "Essentials", kind: "SUBSCRIPTION" as const, onboardingCents: 0, cardFeeCents: 960, feeCharged: true, taxCents: 0, periodLabel: "Dec 1 – Dec 31, 2026" };
const sum = (l: { cents: number }[]) => l.reduce((n, x) => n + x.cents, 0);

describe("receipt lines", () => {
  it("package plus the 3% fee add up to what was paid", () => {
    const r = receiptLines({ ...base, paidCents: 32960 });
    expect(r.description).toBe("Monthly package: Essentials");
    expect(r.lines).toEqual([{ label: "Monthly package: Essentials", detail: "Dec 1 – Dec 31, 2026", cents: 32000 }, { label: "Credit card fee (3%)", cents: 960 }]);
    expect(sum(r.lines)).toBe(32960);
  });
  it("a refunded fee isn't on the receipt", () => {
    const r = receiptLines({ ...base, feeCharged: false, paidCents: 32000 });
    expect(r.lines).toHaveLength(1);
    expect(sum(r.lines)).toBe(32000);
  });
  it("onboarding fee payments and tax", () => {
    const r = receiptLines({ ...base, kind: "ONBOARDING", periodLabel: null, taxCents: 100, paidCents: 50000 + 1500 + 100, cardFeeCents: 1500 });
    expect(r.description).toBe("Onboarding fee");
    expect(sum(r.lines)).toBe(51600);
    expect(r.lines.map((l) => l.label)).toEqual(["Onboarding fee", "Credit card fee (3%)", "Tax"]);
  });
  it("only credit cards, Link, outside and unknown methods keep the fee", () => {
    expect(feeIsCharged("card", "credit")).toBe(true);
    expect(feeIsCharged("card", "debit")).toBe(false);
    expect(feeIsCharged("us_bank_account", null)).toBe(false);
    expect(feeIsCharged("link", null)).toBe(true);
    expect(feeIsCharged("outside", null)).toBe(true);
    expect(feeIsCharged(null, null)).toBe(true);
  });
  it("names how it was paid", () => {
    expect(methodLabel({ type: "card", funding: "credit", brand: "visa", last4: "4242" })).toBe("Visa ending 4242");
    expect(methodLabel({ type: "us_bank_account", funding: null, last4: "6789" })).toBe("Bank account ending 6789");
    expect(methodLabel({ type: "outside", funding: null, outsideMethod: "Check" })).toBe("Check (paid outside the portal)");
  });
  it("next payment wording", () => {
    const d = new Date("2027-01-01T12:00:00Z");
    expect(nextPaymentText({ nextChargeOn: d, nextChargeCents: 32960, nextIsFirstBill: false })).toMatch(/^Your next payment of \$329\.60 is scheduled for/);
    expect(nextPaymentText({ nextChargeOn: d, nextChargeCents: 32000, nextIsFirstBill: true })).toMatch(/^Your monthly billing of \$320\.00 starts/);
    expect(nextPaymentText({ nextChargeOn: null, nextChargeCents: null, nextIsFirstBill: false })).toBeNull();
  });
  it("makes a PDF", async () => {
    const bytes = await receiptPdf({ clientName: "ideal siding", paidOn: new Date(), amountCents: 32960, paidWith: "Visa ending 4242", invoiceNumber: "BC-0142", description: "x", periodLabel: null, lines: receiptLines({ ...base, paidCents: 32960 }).lines, nextChargeOn: new Date(), nextChargeCents: 32960, nextIsFirstBill: false });
    expect(Buffer.from(bytes).subarray(0, 5).toString()).toBe("%PDF-");
  });
});
