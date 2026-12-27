import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { applyCardFeeToDraft, reconcileCardFee } from "@/stripe/handlers/cardFee";
import { CARD_FEE_DESCRIPTION } from "@/domain/cardFee";
import { resetDb } from "../helpers/db";
import { invoice } from "./fixtures";
import { isCardFeeLine } from "@/stripe/lines";

const ON = { enabled: true, rateBasisPoints: 300, excludedStates: ["CT"] };

function fakeStripe(pm: { type: string; card?: { funding: string; brand?: string; wallet?: { type: string } } } | null, state = "TX") {
  return {
    subscriptions: { retrieve: vi.fn(async () => ({ id: "sub_1", default_payment_method: pm ? { id: "pm_1", ...pm } : null })) },
    customers: { retrieve: vi.fn(async () => ({ id: "cus_1", address: { state }, invoice_settings: { default_payment_method: null } })) },
    invoiceItems: { create: vi.fn(async () => ({ id: "ii_1" })) },
    // By default the live invoice equals the event payload; tests override to simulate staleness.
    invoices: { retrieve: vi.fn(async (id: string) => ({ ...(liveInvoices.get(id) as object) })) },
    refunds: { list: vi.fn(async () => ({ data: [] as unknown[] })), create: vi.fn(async () => ({ id: "re_1" })) },
    paymentIntents: { create: vi.fn(async () => ({ id: "pi_fee" })) },
  } as unknown as Stripe & {
    paymentIntents: { create: ReturnType<typeof vi.fn> };
    invoiceItems: { create: ReturnType<typeof vi.fn> };
    refunds: { list: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> };
  };
}

const liveInvoices = new Map<string, unknown>();
const draft = (over: Record<string, unknown> = {}) => {
  const inv = invoice({ status: "draft", subtotal: 100000, total_discount_amounts: [{ amount: 20000, discount: "di_1" }], ...over });
  liveInvoices.set(inv.id!, inv);
  return inv;
};

beforeEach(async () => {
  await resetDb();
  await db.setting.create({ data: { key: "cardFee", value: ON } });
});

describe("applyCardFeeToDraft", () => {
  it("adds 3% of the discounted amount for a credit card, not discountable", async () => {
    const s = fakeStripe({ type: "card", card: { funding: "credit" } });
    expect(await applyCardFeeToDraft(draft(), s)).toBe("added");
    expect(s.invoiceItems.create).toHaveBeenCalledTimes(1);
    expect(s.invoiceItems.create).toHaveBeenCalledWith(
      expect.objectContaining({
        invoice: "in_1",
        customer: "cus_1",
        amount: 2400, // 3% of $800 (=$1,000 − $200 discount)
        currency: "usd",
        description: CARD_FEE_DESCRIPTION,
        discountable: false,
        metadata: { bc_card_fee: "1" },
      }),
      { idempotencyKey: "bc-card-fee-in_1" },
    );
    expect(await db.auditLog.count({ where: { action: "card_fee_added" } })).toBe(1);
  });

  it("adds the fee when the saved method is Stripe Link recorded as a card (brand link, funding unknown)", async () => {
    const s = fakeStripe({ type: "card", card: { funding: "unknown", brand: "link", wallet: { type: "link" } } });
    expect(await applyCardFeeToDraft(draft(), s)).toBe("added");
    expect(s.invoiceItems.create).toHaveBeenCalledWith(expect.objectContaining({ amount: 2400 }), { idempotencyKey: "bc-card-fee-in_1" });
  });

  it("does nothing when the invoice already has a portal fee line (replayed event)", async () => {
    const s = fakeStripe({ type: "card", card: { funding: "credit" } });
    const inv = draft({ lines: { data: [{ id: "il_f", amount: 2400, description: CARD_FEE_DESCRIPTION, metadata: { bc_card_fee: "1" } }] } });
    expect(await applyCardFeeToDraft(inv, s)).toBe("skipped_exists");
    expect(s.invoiceItems.create).not.toHaveBeenCalled();
  });

  it("does nothing when the subscription already carries the legacy 3% fee item (no double charge)", async () => {
    const s = fakeStripe({ type: "card", card: { funding: "credit" } });
    const inv = draft({ lines: { data: [{ id: "il_l", amount: 1950, description: "1 × 3% Credit Card Fee (at $19.50 / month)", metadata: {} }] } });
    expect(await applyCardFeeToDraft(inv, s)).toBe("skipped_exists");
    expect(s.invoiceItems.create).not.toHaveBeenCalled();
  });

  it("skips non-draft invoices without throwing", async () => {
    const s = fakeStripe({ type: "card", card: { funding: "credit" } });
    expect(await applyCardFeeToDraft(draft({ status: "open" }), s)).toBe("skipped_not_draft");
    expect(s.invoiceItems.create).not.toHaveBeenCalled();
  });

  it.each([
    ["debit card", { type: "card", card: { funding: "debit" } }],
    ["ACH", { type: "us_bank_account" }],
    ["no payment method", null],
  ])("skips %s", async (_, pm) => {
    const s = fakeStripe(pm as never);
    expect(await applyCardFeeToDraft(draft(), s)).toBe("skipped_rule");
    expect(s.invoiceItems.create).not.toHaveBeenCalled();
  });

  it("follows the client's payment method from one invoice to the next: ACH, then a credit card, then back to ACH", async () => {
    const ach = { type: "us_bank_account" };
    const credit = { type: "card", card: { funding: "credit" } };
    expect(await applyCardFeeToDraft(draft({ id: "in_m1" }), fakeStripe(ach))).toBe("skipped_rule");
    // The client switches to a credit card (or a new client signs up with one): the next invoice carries the fee.
    const withCard = fakeStripe(credit);
    expect(await applyCardFeeToDraft(draft({ id: "in_m2" }), withCard)).toBe("added");
    expect(withCard.invoiceItems.create).toHaveBeenCalledWith(expect.objectContaining({ invoice: "in_m2", amount: 2400 }), expect.anything());
    // And back to the bank: no fee again.
    const backToAch = fakeStripe(ach);
    expect(await applyCardFeeToDraft(draft({ id: "in_m3" }), backToAch)).toBe("skipped_rule");
    expect(backToAch.invoiceItems.create).not.toHaveBeenCalled();
  });

  it("adds the fee for a Stripe Link default payment method", async () => {
    const s = fakeStripe({ type: "link" });
    expect(await applyCardFeeToDraft(draft({ id: "in_link" }), s)).toBe("added");
    expect(s.invoiceItems.create).toHaveBeenCalledWith(expect.objectContaining({ invoice: "in_link", amount: 2400, description: CARD_FEE_DESCRIPTION }), expect.anything());
  });

  it("recognises its own line by description too (the new wording and the old)", () => {
    expect(isCardFeeLine({ description: CARD_FEE_DESCRIPTION, metadata: {} })).toBe(true);
    expect(isCardFeeLine({ description: "Credit card processing fee (3%)", metadata: {} })).toBe(true);
    expect(isCardFeeLine({ description: "1 × 3% Credit Card Fee (at $19.50 / month)", metadata: {} })).toBe(true);
    expect(isCardFeeLine({ description: "Growth", metadata: {} })).toBe(false);
  });

  it("skips excluded states and one-off invoices", async () => {
    expect(await applyCardFeeToDraft(draft(), fakeStripe({ type: "card", card: { funding: "credit" } }, "CT"))).toBe("skipped_rule");
    expect(await applyCardFeeToDraft(draft({ billing_reason: "manual" }), fakeStripe({ type: "card", card: { funding: "credit" } }))).toBe("skipped_rule");
  });

  it("is on automatically when no setting exists, and a rate of 0 stops it", async () => {
    await db.setting.deleteMany();
    const s = fakeStripe({ type: "card", card: { funding: "credit" } });
    expect(await applyCardFeeToDraft(draft(), s)).toBe("added");
    await db.setting.create({ data: { key: "cardFee", value: { enabled: true, rateBasisPoints: 0, excludedStates: [] } } });
    const s2 = fakeStripe({ type: "card", card: { funding: "credit" } });
    expect(await applyCardFeeToDraft(draft({ id: "in_2" }), s2)).toBe("skipped_rule");
  });
});

describe("reconcileCardFee", () => {
  const withFee = (over: Record<string, unknown> = {}) =>
    invoice({
      status: "paid",
      lines: {
        data: [
          { id: "il_1", amount: 80000, description: "Growth", metadata: {} },
          { id: "il_f", amount: 2400, description: CARD_FEE_DESCRIPTION, metadata: { bc_card_fee: "1" } },
        ],
      },
      ...over,
    });

  it("keeps the fee when paid through Stripe Link, and refunds it for a debit card", async () => {
    const link = fakeStripe(null);
    expect(await reconcileCardFee(withFee(), { type: "link", funding: null, chargeId: "ch_l" }, link)).toBe("ok");
    expect(link.refunds.create).not.toHaveBeenCalled();
    const debit = fakeStripe(null);
    expect(await reconcileCardFee(withFee(), { type: "card", funding: "debit", chargeId: "ch_d" }, debit)).toBe("refunded");
  });

  it("refunds the fee when paid by ACH, once", async () => {
    const s = fakeStripe(null);
    expect(await reconcileCardFee(withFee(), { type: "us_bank_account", funding: null, chargeId: "ch_1" }, s)).toBe("refunded");
    expect(s.refunds.create).toHaveBeenCalledWith({ charge: "ch_1", amount: 2400, metadata: { bc_card_fee_refund: "1", invoice: "in_1" } });

    s.refunds.list.mockResolvedValueOnce({ data: [{ id: "re_1", metadata: { bc_card_fee_refund: "1", invoice: "in_1" } }] });
    expect(await reconcileCardFee(withFee(), { type: "us_bank_account", funding: null, chargeId: "ch_1" }, s)).toBe("ok");
    expect(s.refunds.create).toHaveBeenCalledTimes(1);
  });

  it("refunds the fee when paid by a debit card", async () => {
    const s = fakeStripe(null);
    expect(await reconcileCardFee(withFee(), { type: "card", funding: "debit", chargeId: "ch_1" }, s)).toBe("refunded");
  });

  it("keeps the fee when paid by credit card", async () => {
    const s = fakeStripe(null);
    expect(await reconcileCardFee(withFee(), { type: "card", funding: "credit", chargeId: "ch_1" }, s)).toBe("ok");
    expect(s.refunds.create).not.toHaveBeenCalled();
  });

  it("charges the 3% afterwards to the same card when a credit card paid an invoice without a fee", async () => {
    const s = fakeStripe(null);
    const inv = invoice({ status: "paid", subtotal: 100000, total_discount_amounts: [{ amount: 20000, discount: "di_1" }] });
    expect(await reconcileCardFee(inv, { type: "card", funding: "credit", chargeId: "ch_1", paymentMethodId: "pm_9" }, s)).toBe("charged_late");
    expect(s.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 2400, customer: "cus_1", payment_method: "pm_9", off_session: true, confirm: true, metadata: expect.objectContaining({ bc_late_card_fee: "1", invoice: "in_1" }) }),
      { idempotencyKey: "bc-late-card-fee-in_1" },
    );
    expect(await db.auditLog.count({ where: { action: "card_fee_added_late" } })).toBe(1);
  });

  it("logs an uncollected fee when the late charge fails or there is no saved card", async () => {
    const s = fakeStripe(null);
    s.paymentIntents.create.mockRejectedValueOnce(new Error("card declined"));
    const inv = invoice({ status: "paid" });
    expect(await reconcileCardFee(inv, { type: "card", funding: "credit", chargeId: "ch_1", paymentMethodId: "pm_9" }, s)).toBe("logged_uncollected");
    expect(await reconcileCardFee(inv, { type: "card", funding: "credit", chargeId: "ch_1" }, fakeStripe(null))).toBe("logged_uncollected");
    expect(await db.auditLog.count({ where: { action: "card_fee_uncollected" } })).toBe(2);
  });

  it("does not charge a late fee for a debit card or a state that is excluded", async () => {
    const s = fakeStripe(null, "CT");
    const inv = invoice({ status: "paid" });
    expect(await reconcileCardFee(inv, { type: "card", funding: "credit", chargeId: "ch_1", paymentMethodId: "pm_9" }, s)).toBe("logged_uncollected");
    expect(s.paymentIntents.create).not.toHaveBeenCalled();
  });

  it("leaves legacy fee items alone (handled at migration)", async () => {
    const s = fakeStripe(null);
    const inv = invoice({ status: "paid", lines: { data: [{ id: "il_l", amount: 1950, description: "1 × 3% Credit Card Fee", metadata: {} }] } });
    expect(await reconcileCardFee(inv, { type: "us_bank_account", funding: null, chargeId: "ch_1" }, s)).toBe("ok");
    expect(s.refunds.create).not.toHaveBeenCalled();
  });

  it("does nothing without a charge (paid out of band)", async () => {
    const s = fakeStripe(null);
    expect(await reconcileCardFee(withFee(), null, s)).toBe("ok");
  });
});

describe("applyCardFeeToDraft: stale or retried events (review C1/I2)", () => {
  it("re-reads the invoice: a retry whose payload predates the fee line adds nothing", async () => {
    const s = fakeStripe({ type: "card", card: { funding: "credit" } });
    const stale = draft();
    liveInvoices.set("in_1", { ...stale, lines: { data: [{ id: "il_f", amount: 2400, description: CARD_FEE_DESCRIPTION, metadata: { bc_card_fee: "1" } }], has_more: false } });
    expect(await applyCardFeeToDraft(stale, s)).toBe("skipped_exists");
    expect(s.invoiceItems.create).not.toHaveBeenCalled();
  });

  it("re-reads the invoice: a late invoice.created for an invoice already paid is skipped, not thrown", async () => {
    const s = fakeStripe({ type: "card", card: { funding: "credit" } });
    const stale = draft();
    liveInvoices.set("in_1", { ...stale, status: "paid" });
    expect(await applyCardFeeToDraft(stale, s)).toBe("skipped_not_draft");
    expect(s.invoiceItems.create).not.toHaveBeenCalled();
  });

  it("a draft deleted after the event was sent is skipped, not thrown (the webhook must answer OK so Stripe stops retrying)", async () => {
    const s = fakeStripe({ type: "card", card: { funding: "credit" } });
    const gone = draft();
    (s.invoices.retrieve as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("No such invoice: 'in_1'"), { type: "StripeInvalidRequestError", code: "resource_missing" }));
    expect(await applyCardFeeToDraft(gone, s)).toBe("skipped_gone");
    expect(s.invoiceItems.create).not.toHaveBeenCalled();
    expect(await db.auditLog.count({ where: { action: "card_fee_skipped" } })).toBe(1);
  });

  it("any other failure reading the invoice still throws, so Stripe retries", async () => {
    const s = fakeStripe({ type: "card", card: { funding: "credit" } });
    const inv = draft();
    (s.invoices.retrieve as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("Stripe is down"), { type: "StripeAPIError" }));
    await expect(applyCardFeeToDraft(inv, s)).rejects.toThrow("Stripe is down");
  });

  it("Stripe refusing the item (invoice finalised meanwhile) is a logged skip, not an exception", async () => {
    const s = fakeStripe({ type: "card", card: { funding: "credit" } });
    s.invoiceItems.create.mockRejectedValueOnce(Object.assign(new Error("Invoice is not editable"), { type: "StripeInvalidRequestError" }));
    expect(await applyCardFeeToDraft(draft(), s)).toBe("skipped_not_draft");
    expect(await db.auditLog.count({ where: { action: "card_fee_skipped" } })).toBe(1);
  });
});

