import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type Stripe from "stripe";
import { getPaidMethod } from "@/stripe/deps";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : /\.tsx?$/.test(f) ? [join(dir, f)] : []));
}

describe("Stripe expand depth", () => {
  it("no expand path in the code goes more than 4 levels deep (Stripe refuses it)", () => {
    const bad: string[] = [];
    for (const f of files("src")) {
      for (const m of readFileSync(f, "utf8").matchAll(/expand:\s*\[([^\]]*)\]/g)) {
        for (const p of m[1].matchAll(/"([^"]+)"/g)) if (p[1].split(".").length > 4) bad.push(`${f}: ${p[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("finds the payment method and the processing fee with shallow expansions", async () => {
    const calls: { expand?: string[] }[] = [];
    const charge = { id: "ch_1", balance_transaction: "txn_1", payment_method: "pm_1", payment_method_details: { type: "card", card: { funding: "credit", brand: "visa", last4: "8096" } } };
    const stripe = {
      invoicePayments: { list: async (a: { expand?: string[] }) => { calls.push(a); return { data: [{ payment: { payment_intent: { latest_charge: charge } } }] }; } },
      balanceTransactions: { retrieve: async () => ({ fee: 1051 }) },
    } as unknown as Stripe;
    const m = await getPaidMethod({ id: "in_1" } as Stripe.Invoice, stripe);
    expect(m).toMatchObject({ chargeId: "ch_1", feeCents: 1051, type: "card" });
    expect(Math.max(...calls[0].expand!.map((e) => e.split(".").length))).toBeLessThanOrEqual(4);
  });

  it("still returns the method when the fee lookup fails", async () => {
    const charge = { id: "ch_1", balance_transaction: "txn_1", payment_method_details: { type: "card", card: { funding: "credit", brand: "visa", last4: "8096" } } };
    const stripe = {
      invoicePayments: { list: async () => ({ data: [{ payment: { payment_intent: { latest_charge: charge } } }] }) },
      balanceTransactions: { retrieve: async () => { throw new Error("nope"); } },
    } as unknown as Stripe;
    expect(await getPaidMethod({ id: "in_1" } as Stripe.Invoice, stripe)).toMatchObject({ chargeId: "ch_1", feeCents: null });
  });
});
