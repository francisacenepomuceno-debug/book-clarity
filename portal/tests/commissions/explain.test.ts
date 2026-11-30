import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { explainUnearnedPayments, recordPaymentCommission } from "@/commissions/engine";
import { resetDb } from "../helpers/db";

let clientId = "";
let exec = "";
let n = 0;
const pay = (over: Record<string, unknown> = {}, paidAt = "2026-11-20T15:00:00Z") => {
  n += 1;
  return db.invoice.create({
    data: { stripeInvoiceId: `in_${n}`, clientId, stripeSubscriptionId: "sub_x", status: "paid", kind: "SUBSCRIPTION", subtotalCents: 35000, totalCents: 35000, amountPaidCents: 35000, paidAt: new Date(paidAt), periodStart: new Date(paidAt), periodEnd: new Date(paidAt), ...over },
  });
};

beforeEach(async () => {
  await resetDb();
  n = 0;
  await db.user.create({ data: { id: "u1", email: "u@x.co", name: "U", role: "OWNER" } });
  exec = (await db.executive.create({ data: { name: "Exec A" } })).id;
  clientId = (await db.client.create({ data: { name: "Hub", stripeCustomerId: "cus_h", stripeSubscriptionId: "sub_x", commissionMonthsBeforePortal: 3 } })).id;
});

describe("why a paid bill earned no commission", () => {
  it("names the first thing that stops it, and says nothing about bills that did earn", async () => {
    // No owner at all.
    await pay();
    expect((await explainUnearnedPayments(clientId))[0].reason).toMatch(/No commission owner is set/);

    // Owner starts after the payment.
    await db.commissionShare.create({ data: { clientId, executiveId: exec, rateBp: 1000, effectiveFrom: new Date("2026-11-25T00:00:00Z"), createdById: "u1" } });
    expect((await explainUnearnedPayments(clientId))[0].reason).toMatch(/starts .* after this payment/);

    // Owner in force, but the bill is history.
    await db.commissionShare.updateMany({ where: { clientId }, data: { effectiveFrom: new Date("2026-01-01T00:00:00Z") } });
    await db.invoice.updateMany({ where: { clientId }, data: { backfilled: true } });
    expect((await explainUnearnedPayments(clientId))[0].reason).toMatch(/Counted as history/);

    // Nothing blocking: eligible, then earns and drops off the list.
    const inv = await db.invoice.findFirstOrThrow({ where: { clientId } });
    await db.invoice.update({ where: { id: inv.id }, data: { backfilled: false } });
    expect((await explainUnearnedPayments(clientId))[0].reason).toMatch(/Nothing is blocking/);
    await recordPaymentCommission(inv.id);
    expect(await explainUnearnedPayments(clientId)).toEqual([]);
  });

  it("reports a window that is already full", async () => {
    await db.client.update({ where: { id: clientId }, data: { commissionMonthsBeforePortal: 12 } });
    await db.commissionShare.create({ data: { clientId, executiveId: exec, rateBp: 1000, effectiveFrom: new Date("2026-01-01T00:00:00Z"), createdById: "u1" } });
    await pay();
    expect((await explainUnearnedPayments(clientId))[0].reason).toMatch(/All 12 commission months are already earned/);
  });
});
