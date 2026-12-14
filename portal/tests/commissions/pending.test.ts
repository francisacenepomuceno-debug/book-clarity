import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { pendingPayments } from "@/commissions/pending";
import { resetDb } from "../helpers/db";

const at = new Date("2026-03-10T15:00:00Z");
async function inv(clientId: string, n: string, extra: Record<string, unknown> = {}) {
  return db.invoice.create({
    data: { stripeInvoiceId: `in_${n}`, clientId, status: "open", kind: "SUBSCRIPTION", subtotalCents: 80000, totalCents: 80000, periodStart: at, periodEnd: at, paymentMethodType: "us_bank_account", ...extra },
  });
}

describe("pendingPayments", () => {
  let a: string; let b: string; let joe: string; let jose: string;
  beforeEach(async () => {
    await resetDb();
    a = (await db.client.create({ data: { name: "Stand In A", stripeCustomerId: "cus_a", status: "CURRENT", type: "DIRECT" } })).id;
    b = (await db.client.create({ data: { name: "Stand In B", stripeCustomerId: "cus_b", status: "CURRENT", type: "DIRECT" } })).id;
    joe = (await db.executive.create({ data: { name: "Joe Test", kind: "AFFILIATE" } })).id;
    jose = (await db.executive.create({ data: { name: "Jose Test" } })).id;
    for (const [e, r] of [[joe, 1000], [jose, 2500]] as const) await db.commissionShare.create({ data: { clientId: a, executiveId: e, rateBp: r, effectiveFrom: new Date("2026-01-01"), createdById: "u" } });
  });

  it("lists processing bank payments with the commission waiting on them", async () => {
    await inv(a, "1", { processingSince: at, onboardingCents: 10000 });
    const rows = await pendingPayments();
    expect(rows).toHaveLength(1);
    expect(rows[0].clientName).toBe("Stand In A");
    expect(rows[0].method).toBe("ACH");
    expect(rows[0].holding).toEqual(expect.arrayContaining([{ name: "Joe Test", amountCents: 7000 }, { name: "Jose Test", amountCents: 17500 }]));
  });

  it("leaves out paid, failed-and-cleared, and not-yet-processing invoices", async () => {
    await inv(a, "2", { processingSince: at, status: "paid", amountPaidCents: 80000, paidAt: at });
    await inv(b, "3");
    expect(await pendingPayments()).toHaveLength(0);
  });
});
