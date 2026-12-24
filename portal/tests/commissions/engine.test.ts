import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { postMissedCommissions, recordPaymentCommission, recordRefundClawback, recomputeClient } from "@/commissions/engine";
import { resetDb } from "../helpers/db";

let clientId: string;
let jose: string;
let n = 0;

async function paidInvoice(paidAt: string, amountPaidCents = 82400, cardFeeCents = 2400) {
  n += 1;
  return db.invoice.create({
    data: {
      stripeInvoiceId: `in_${n}`,
      clientId,
      status: "paid",
      kind: "SUBSCRIPTION",
      subtotalCents: amountPaidCents - cardFeeCents,
      totalCents: amountPaidCents,
      cardFeeCents,
      amountPaidCents,
      paidAt: new Date(paidAt),
      periodStart: new Date(paidAt),
      periodEnd: new Date(paidAt),
    },
  });
}

const entries = () => db.commissionEntry.findMany({ orderBy: [{ occurredAt: "asc" }, { kind: "asc" }] });

beforeEach(async () => {
  await resetDb();
  n = 0;
  clientId = (await db.client.create({ data: { name: "Acme", stripeCustomerId: "cus_1", status: "CURRENT" } })).id;
  jose = (await db.executive.create({ data: { name: "Jose" } })).id;
  await db.commissionShare.create({ data: { clientId, executiveId: jose, rateBp: 1000, effectiveFrom: new Date("2026-01-01"), createdById: "u" } });
});

describe("recordPaymentCommission", () => {
  it("earns 10% of the package amount (card fee excluded) in the month paid", async () => {
    const inv = await paidInvoice("2026-11-15T15:00:00Z");
    expect(await recordPaymentCommission(inv.id)).toBe(1);
    const [e] = await entries();
    expect(e).toMatchObject({ kind: "EARNED", executiveId: jose, baseCents: 80000, rateBp: 1000, amountCents: 8000, month: "2026-11", windowIndex: 1 });
  });

  it("is idempotent", async () => {
    const inv = await paidInvoice("2026-11-15T15:00:00Z");
    await recordPaymentCommission(inv.id);
    expect(await recordPaymentCommission(inv.id)).toBe(0);
    expect(await db.commissionEntry.count()).toBe(1);
  });

  it("stops after the 12th paid month, counting months earned before the portal", async () => {
    await db.client.update({ where: { id: clientId }, data: { commissionMonthsBeforePortal: 11 } });
    const a = await paidInvoice("2026-10-15T15:00:00Z");
    const b = await paidInvoice("2026-11-15T15:00:00Z");
    expect(await recordPaymentCommission(a.id)).toBe(1);
    expect(await recordPaymentCommission(b.id)).toBe(0);
    expect((await entries())[0].windowIndex).toBe(12);
  });

  it("a $0 (100% off) month earns nothing and doesn't use up the window", async () => {
    await db.client.update({ where: { id: clientId }, data: { commissionMonthsBeforePortal: 10 } });
    const i1 = await paidInvoice("2026-08-15T15:00:00Z");
    const free = await paidInvoice("2026-09-15T15:00:00Z", 0, 0);
    const i3 = await paidInvoice("2026-10-15T15:00:00Z");
    const i4 = await paidInvoice("2026-11-15T15:00:00Z");
    for (const i of [i1, free, i3, i4]) await recordPaymentCommission(i.id);
    expect((await entries()).map((e) => e.windowIndex)).toEqual([11, 12]);
  });

  it("does nothing for a client without a commission owner", async () => {
    await db.commissionShare.deleteMany();
    const inv = await paidInvoice("2026-11-15T15:00:00Z");
    expect(await recordPaymentCommission(inv.id)).toBe(0);
  });

  it("ignores unpaid and non-subscription invoices", async () => {
    const inv = await paidInvoice("2026-11-15T15:00:00Z");
    await db.invoice.update({ where: { id: inv.id }, data: { kind: "ONBOARDING" } });
    expect(await recordPaymentCommission(inv.id)).toBe(0);
    await db.invoice.update({ where: { id: inv.id }, data: { kind: "SUBSCRIPTION", status: "open" } });
    expect(await recordPaymentCommission(inv.id)).toBe(0);
  });

  it("posts to the next open month when the payment's month is already paid out", async () => {
    await db.commissionStatement.create({ data: { executiveId: jose, month: "2026-11", status: "PAID", paidAt: new Date(), totalCents: 0 } });
    const inv = await paidInvoice("2026-11-20T15:00:00Z");
    await recordPaymentCommission(inv.id);
    expect((await entries())[0].month).toBe("2026-12");
  });
});

describe("recordRefundClawback", () => {
  it("claws back proportionally, once per refund", async () => {
    const inv = await paidInvoice("2026-11-15T15:00:00Z");
    await recordPaymentCommission(inv.id);
    expect(await recordRefundClawback(inv.id, { refundKey: "re_1", packageCents: 40000, at: new Date("2026-12-03T15:00:00Z") })).toBe(1);
    expect(await recordRefundClawback(inv.id, { refundKey: "re_1", packageCents: 40000, at: new Date("2026-12-03T15:00:00Z") })).toBe(0);
    const claw = (await entries()).find((e) => e.kind === "CLAWBACK")!;
    expect(claw).toMatchObject({ amountCents: -4000, month: "2026-12", refundKey: "re_1", executiveId: jose });
  });

  it("never claws back more than was earned across refunds", async () => {
    const inv = await paidInvoice("2026-11-15T15:00:00Z");
    await recordPaymentCommission(inv.id);
    await recordRefundClawback(inv.id, { refundKey: "re_1", packageCents: 60000, at: new Date("2026-12-03") });
    await recordRefundClawback(inv.id, { refundKey: "re_2", packageCents: 60000, at: new Date("2026-12-04") });
    const total = (await entries()).filter((e) => e.kind === "CLAWBACK").reduce((s, e) => s + e.amountCents, 0);
    expect(total).toBe(-8000);
  });

  it("no commission, nothing to claw back", async () => {
    const inv = await paidInvoice("2026-11-15T15:00:00Z");
    expect(await recordRefundClawback(inv.id, { refundKey: "re_1", packageCents: 40000, at: new Date() })).toBe(0);
  });
});

describe("recomputeClient", () => {
  it("records every paid invoice once, oldest first", async () => {
    await paidInvoice("2026-10-15T15:00:00Z");
    await paidInvoice("2026-11-15T15:00:00Z");
    expect(await recomputeClient(clientId)).toBe(2);
    expect(await recomputeClient(clientId)).toBe(0);
    expect((await entries()).map((e) => e.windowIndex)).toEqual([1, 2]);
  });
});

describe("commissionGroup window for other packages", () => {
  it("another package gets 12 paid months unless its own window is set; the main package follows the client's type", async () => {
    const { commissionGroup } = await import("@/commissions/engine");
    const sub = (type: "DIRECT" | "ACE") => ({ type, stripeSubscriptionId: "sub_main", commissionMonthsBeforePortal: 0 });
    expect(commissionGroup(sub("ACE"), "sub_other", 1)).toMatchObject({ isMain: false, windowMonths: 12, monthsBefore: 1 });
    expect(commissionGroup(sub("DIRECT"), "sub_other", 1)).toMatchObject({ isMain: false, windowMonths: 12, monthsBefore: 1 });
    const subs = [{ subscriptionId: "sub_other", packageId: "pk", monthsBefore: 2, windowMonths: 6 }];
    expect(commissionGroup(sub("DIRECT"), "sub_other", 0, subs)).toMatchObject({ isMain: false, windowMonths: 6, monthsBefore: 2 });
    expect(commissionGroup(sub("ACE"), "sub_main")).toMatchObject({ isMain: true, windowMonths: 6 });
  });
});

describe("an ended subscription and its restart are one window", () => {
  it("shares one set of paid months across both subscriptions on the same package", async () => {
    const { commissionGroup, groupSubsOf } = await import("@/commissions/engine");
    const pkg = await db.package.create({ data: { name: "Growth", monthlyPriceCents: 65000, onboardingFeeCents: 0 } });
    await db.client.update({ where: { id: clientId }, data: { type: "DIRECT", stripeSubscriptionId: "sub_new", packageId: pkg.id, commissionMonthsBeforePortal: 6 } });
    await db.clientSubscription.create({ data: { clientId, stripeSubscriptionId: "sub_old", packageId: pkg.id, commissionMonthsBeforePortal: 1, endedAt: new Date("2026-12-04") } });
    await db.clientSubscription.create({ data: { clientId, stripeSubscriptionId: "sub_new", packageId: pkg.id } });
    const client = await db.client.findUniqueOrThrow({ where: { id: clientId } });
    const subs = groupSubsOf(client, await db.clientSubscription.findMany({ where: { clientId } }));
    // Same group seen from either subscription: 6 before the portal + 1 on the old subscription.
    for (const id of ["sub_old", "sub_new"]) {
      expect(commissionGroup(client, id, 0, subs)).toMatchObject({ isMain: true, windowMonths: 12, monthsBefore: 7 });
    }
    // An invoice on the old subscription counts toward the same window: 7 + 4 paid = 11, so the 5th is the last.
    const inv = async (id: string, at: string, sub: string) => db.invoice.create({ data: { stripeInvoiceId: id, clientId, stripeSubscriptionId: sub, status: "paid", kind: "SUBSCRIPTION", subtotalCents: 65000, totalCents: 65000, amountPaidCents: 65000, paidAt: new Date(at), periodStart: new Date(at), periodEnd: new Date(at) } });
    const made = [await inv("a", "2026-12-01T15:00:00Z", "sub_old"), await inv("b", "2027-01-04T15:00:00Z", "sub_new"), await inv("c", "2027-02-04T15:00:00Z", "sub_new"), await inv("d", "2027-03-04T15:00:00Z", "sub_new"), await inv("e", "2027-04-04T15:00:00Z", "sub_new"), await inv("f", "2027-05-04T15:00:00Z", "sub_new")];
    for (const m of made) await recordPaymentCommission(m.id);
    expect((await entries()).map((e) => e.windowIndex)).toEqual([8, 9, 10, 11, 12]);
  });

  it("does not merge different packages", async () => {
    const { commissionGroup, groupSubsOf } = await import("@/commissions/engine");
    const [p1, p2] = await Promise.all([db.package.create({ data: { name: "Growth", monthlyPriceCents: 65000, onboardingFeeCents: 0 } }), db.package.create({ data: { name: "AR/AP", monthlyPriceCents: 60000, onboardingFeeCents: 0 } })]);
    await db.client.update({ where: { id: clientId }, data: { stripeSubscriptionId: "sub_g", packageId: p1.id } });
    await db.clientSubscription.createMany({ data: [{ clientId, stripeSubscriptionId: "sub_g", packageId: p1.id }, { clientId, stripeSubscriptionId: "sub_ar", packageId: p2.id, commissionMonthsBeforePortal: 6 }] });
    const client = await db.client.findUniqueOrThrow({ where: { id: clientId } });
    const subs = groupSubsOf(client, await db.clientSubscription.findMany({ where: { clientId } }));
    expect(commissionGroup(client, "sub_ar", 0, subs)).toMatchObject({ isMain: false, monthsBefore: 6, subscriptionIds: ["sub_ar"] });
  });
});

describe("a client's own commission window", () => {
  it("overrides the Direct/ACE default and stops commission after that many paid months", async () => {
    const { commissionGroup } = await import("@/commissions/engine");
    await db.client.update({ where: { id: clientId }, data: { commissionWindowMonths: 6, commissionMonthsBeforePortal: 1 } });
    const client = await db.client.findUniqueOrThrow({ where: { id: clientId } });
    expect(commissionGroup(client, null)).toMatchObject({ windowMonths: 6, monthsBefore: 1 });
    const made = [];
    for (let m = 1; m <= 6; m++) made.push(await paidInvoice(`2026-0${m}-15T15:00:00Z`));
    for (const inv of made) await recordPaymentCommission(inv.id);
    expect((await entries()).map((e) => e.windowIndex)).toEqual([2, 3, 4, 5, 6]);
  });
});

describe("months before the portal on an earlier subscription of the main package", () => {
  it("can be set to 0 so the shared window counts only the client's own months", async () => {
    const { commissionGroup, groupSubsOf } = await import("@/commissions/engine");
    const pkg = await db.package.create({ data: { name: "Growth", monthlyPriceCents: 65000, onboardingFeeCents: 0 } });
    await db.client.update({ where: { id: clientId }, data: { stripeSubscriptionId: "sub_new", packageId: pkg.id, commissionMonthsBeforePortal: 0, commissionWindowMonths: 6 } });
    await db.clientSubscription.create({ data: { clientId, stripeSubscriptionId: "sub_new", packageId: pkg.id } });
    const old = await db.clientSubscription.create({ data: { clientId, stripeSubscriptionId: "sub_old", packageId: pkg.id, commissionMonthsBeforePortal: 1 } });
    const group = async () => {
      const c = await db.client.findUniqueOrThrow({ where: { id: clientId } });
      return commissionGroup(c, "sub_new", 0, groupSubsOf(c, await db.clientSubscription.findMany({ where: { clientId } })));
    };
    expect((await group()).monthsBefore).toBe(1);
    await db.clientSubscription.update({ where: { id: old.id }, data: { commissionMonthsBeforePortal: 0 } });
    expect(await group()).toMatchObject({ windowMonths: 6, monthsBefore: 0 });
  });
});

describe("postMissedCommissions (daily safety net)", () => {
  const NOW = new Date("2026-12-25T13:00:00Z");

  it("posts a recent paid bill that earned nothing, once", async () => {
    const inv = await paidInvoice("2026-12-16T21:40:00Z");
    expect(await postMissedCommissions(NOW)).toEqual({ checked: 1, posted: 1 });
    expect((await entries()).map((e) => e.invoiceId)).toEqual([inv.id]);
    expect(await postMissedCommissions(NOW)).toEqual({ checked: 0, posted: 0 });
    expect(await entries()).toHaveLength(1);
  });

  it("leaves history bills and old payments alone", async () => {
    const hist = await paidInvoice("2026-12-10T15:00:00Z");
    await db.invoice.update({ where: { id: hist.id }, data: { backfilled: true } });
    await paidInvoice("2026-09-01T15:00:00Z");
    expect(await postMissedCommissions(NOW)).toEqual({ checked: 0, posted: 0 });
    expect(await entries()).toHaveLength(0);
  });

  it("posts nothing when the commission owner starts after the payment", async () => {
    await db.commissionShare.updateMany({ where: { clientId }, data: { effectiveFrom: new Date("2026-12-24") } });
    await paidInvoice("2026-12-16T21:40:00Z");
    expect(await postMissedCommissions(NOW)).toEqual({ checked: 1, posted: 0 });
  });
});
