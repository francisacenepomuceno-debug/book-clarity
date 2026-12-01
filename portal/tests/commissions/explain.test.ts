import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { explainUnearnedPayments, recordPaymentCommission } from "@/commissions/engine";
import { countPaymentForCommission } from "@/commissions/splits";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));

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
  sessionRef.current = { user: { id: "u1", email: "u@x.co", name: "U", role: "OWNER", totpEnabled: true }, twoFactorVerified: true };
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

  it("an Owner can count a bill that was set aside as history, which then earns in its paid month; if it still can't earn, nothing changes", async () => {
    await db.commissionShare.create({ data: { clientId, executiveId: exec, rateBp: 1000, effectiveFrom: new Date("2026-01-01T00:00:00Z"), createdById: "u1" } });
    const hist = await pay({ backfilled: true });
    const [row] = await explainUnearnedPayments(clientId);
    expect(row.code).toBe("history");
    expect(await countPaymentForCommission(hist.id)).toEqual({ ok: true });
    const e = await db.commissionEntry.findFirstOrThrow({ where: { invoiceId: hist.id } });
    expect([e.month, e.amountCents, e.windowIndex]).toEqual(["2026-11", 3500, 4]);
    expect((await countPaymentForCommission(hist.id)).ok).toBe(false); // already counted

    // An owner that starts later blocks it: it stays history and nothing is posted.
    await db.commissionShare.deleteMany({ where: { clientId } });
    await db.commissionEntry.deleteMany({});
    await db.commissionShare.create({ data: { clientId, executiveId: exec, rateBp: 1000, effectiveFrom: new Date("2026-12-01T00:00:00Z"), createdById: "u1" } });
    await db.invoice.update({ where: { id: hist.id }, data: { backfilled: true } });
    const r = await countPaymentForCommission(hist.id);
    expect(r.ok).toBe(false);
    expect((await db.invoice.findUniqueOrThrow({ where: { id: hist.id } })).backfilled).toBe(true);
    expect(await db.commissionEntry.count()).toBe(0);

    sessionRef.current = { user: { id: "a", email: "a@x.co", name: "A", role: "ADMIN", totpEnabled: false }, twoFactorVerified: false };
    expect((await countPaymentForCommission(hist.id)).ok).toBe(false);
  });
});
