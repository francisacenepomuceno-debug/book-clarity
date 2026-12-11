import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { offerCardAndBankEverywhere, withCardAndBank } from "@/stripe/allowedMethods";
import { resetDb } from "../helpers/db";

async function* iter<T>(xs: T[]) {
  for (const x of xs) yield x;
}

function fake(subs: unknown[], openInvoices: unknown[] = []) {
  return {
    subscriptions: { list: vi.fn(() => iter(subs)), update: vi.fn(async () => ({})) },
    invoices: { list: vi.fn(() => iter(openInvoices)), update: vi.fn(async () => ({})) },
  } as unknown as Stripe & { subscriptions: { update: ReturnType<typeof vi.fn> }; invoices: { update: ReturnType<typeof vi.fn> } };
}

beforeEach(resetDb);

describe("withCardAndBank", () => {
  it("adds what is missing and keeps other methods", () => {
    expect(withCardAndBank(["us_bank_account"])).toEqual(["us_bank_account", "card"]);
    expect(withCardAndBank(["link"])).toEqual(["link", "card", "us_bank_account"]);
    expect(withCardAndBank(null)).toEqual(["card", "us_bank_account"]);
    expect(withCardAndBank(["card", "us_bank_account"])).toBeNull();
  });
});

describe("offerCardAndBankEverywhere", () => {
  it("updates bank-only autopay subscriptions and their open invoices, and skips the rest", async () => {
    const s = fake(
      [
        { id: "sub_bank", status: "past_due", collection_method: "charge_automatically", payment_settings: { payment_method_types: ["us_bank_account"] } },
        { id: "sub_both", status: "active", collection_method: "charge_automatically", payment_settings: { payment_method_types: ["card", "us_bank_account"] } },
        { id: "sub_emailed", status: "active", collection_method: "send_invoice", payment_settings: null },
        { id: "sub_old", status: "canceled", collection_method: "charge_automatically", payment_settings: null },
      ],
      [{ id: "in_open", payment_settings: { payment_method_types: ["us_bank_account"] } }],
    );
    const r = await offerCardAndBankEverywhere(s);
    expect(r).toEqual({ checked: 2, updated: 1, invoicesUpdated: 1, failed: 0 });
    expect(s.subscriptions.update).toHaveBeenCalledTimes(1);
    expect(s.subscriptions.update).toHaveBeenCalledWith("sub_bank", { payment_settings: { payment_method_types: ["us_bank_account", "card"] } });
    expect(s.invoices.update).toHaveBeenCalledWith("in_open", { payment_settings: { payment_method_types: ["us_bank_account", "card"] } });
    expect(await db.auditLog.count({ where: { action: "payment_methods_widened" } })).toBe(1);
  });

  it("counts a failure and keeps going; a refused invoice update does not fail the subscription", async () => {
    const s = fake([
      { id: "sub_1", status: "active", collection_method: "charge_automatically", payment_settings: null },
      { id: "sub_2", status: "active", collection_method: "charge_automatically", payment_settings: null },
    ], [{ id: "in_1", payment_settings: null }]);
    s.subscriptions.update.mockRejectedValueOnce(new Error("nope"));
    s.invoices.update.mockRejectedValueOnce(new Error("finalized"));
    const r = await offerCardAndBankEverywhere(s);
    expect(r).toEqual({ checked: 2, updated: 1, invoicesUpdated: 0, failed: 1 });
  });
});
