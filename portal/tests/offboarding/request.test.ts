import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { resetDb } from "../helpers/db";
import { requestCancellationNow, unpaidBills } from "@/offboarding/request";
import { withdrawOffboarding } from "@/offboarding/offboarding";

const sent: { key: string; to: { email?: string | null }; subject: string; html: string; staff?: boolean }[] = [];
vi.mock("@/notify/send", () => ({
  sendNotice: async (n: { key: string; to: { email?: string | null }; email?: { subject: string; html: string }; staff?: boolean }) => {
    sent.push({ key: n.key, to: n.to, subject: n.email?.subject ?? "", html: n.email?.html ?? "", staff: n.staff });
    return "SENT";
  },
}));

const end = Math.floor(new Date("2027-01-15T12:00:00Z").getTime() / 1000);
const subObj = (id: string, o: Record<string, unknown> = {}) => ({ id, customer: "cus_V", status: "active", ended_at: null, cancel_at: null, metadata: {}, items: { data: [] }, ...o });
const stripe = {
  subscriptions: {
    update: vi.fn(async (id: string, p: Record<string, unknown>) => subObj(id, { cancel_at: p.cancel_at_period_end ? end : null })),
    cancel: vi.fn(async (id: string) => subObj(id, { status: "canceled", ended_at: Math.floor(Date.now() / 1000) })),
  },
};
const s = stripe as unknown as Stripe;
let clientId = "";
const now = new Date("2026-12-30T15:00:00Z");
const input = (o: Partial<Parameters<typeof requestCancellationNow>[0]> = {}) => ({ clientId, subscriptionId: "sub_1", requestedOn: "2026-12-29", refund: "NO_REFUND", when: "period_end" as const, reason: "Price", note: "", ...o });

async function user(name: string, role: "OWNER" | "SUPER_ADMIN" | "ADMIN" | "VIEWER") {
  return db.user.create({ data: { name, email: `${name.toLowerCase()}@bc.test`, role, passwordHash: "x" } });
}

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  sent.length = 0;
  clientId = (await db.client.create({ data: { name: "Sample Person", companyName: "Example Co LLC", email: "s@example.com", stripeCustomerId: "cus_V", stripeSubscriptionId: "sub_1", subscriptionStatus: "active", status: "CURRENT" } })).id;
  await db.clientSubscription.create({ data: { clientId, stripeSubscriptionId: "sub_1", status: "active" } });
});

describe("Client asked to cancel", () => {
  it("cancels at period end, records the request day and refund on the subscription, opens the offboarding at step 1", async () => {
    const r = await requestCancellationNow(input({ refund: "REFUND", note: "closing" }), null, s, now);
    expect(r).toMatchObject({ ok: true, offboarding: true, scheduled: 1, canceled: 0 });
    expect(stripe.subscriptions.update.mock.calls[0][1]).toMatchObject({ cancel_at_period_end: true });
    const row = await db.clientSubscription.findFirstOrThrow({ where: { stripeSubscriptionId: "sub_1" } });
    expect(row.cancelRequestedAt?.toISOString().slice(0, 10)).toBe("2026-12-29");
    expect(row.cancelKind).toBeNull();
    expect(row.cancelReason).toBe("Price: closing (With refund)");
    const o = await db.offboarding.findFirstOrThrow();
    expect(o).toMatchObject({ clientId, refund: "REFUND", lastCloseMonth: "2027-01", completedAt: null });
    expect(o.lastServiceDate?.toISOString().slice(0, 10)).toBe("2027-01-15");
    expect(await db.auditLog.count({ where: { action: "cancellation_requested" } })).toBe(1);
  });

  it("emails the Owners, Super Admin and Admins (not Viewers), once each, as staff notices", async () => {
    await user("Jose", "OWNER"); await user("Francis", "SUPER_ADMIN"); await user("Alex", "ADMIN"); await user("Vera", "VIEWER");
    const r = await requestCancellationNow(input(), null, s, now);
    expect(r).toMatchObject({ ok: true, notified: 3 });
    expect(sent.map((n) => n.to.email).sort()).toEqual(["alex@bc.test", "francis@bc.test", "jose@bc.test"]);
    expect(sent.every((n) => n.staff === true)).toBe(true);
    expect(sent[0].subject).toBe("Cancellation requested: Example Co LLC (no refund)");
    expect(sent[0].html).toContain("asked to cancel on");
    expect(new Set(sent.map((n) => n.key)).size).toBe(3);
  });

  it("mentions an unpaid bill in the alert and reports it", async () => {
    await user("Jose", "OWNER");
    await db.invoice.create({ data: { clientId, stripeInvoiceId: "in_1", stripeSubscriptionId: "sub_1", kind: "SUBSCRIPTION", status: "open", subtotalCents: 10000, totalCents: 10300, amountPaidCents: 0, dueAt: new Date("2027-01-06T12:00:00Z"), periodStart: new Date("2026-12-23T12:00:00Z"), periodEnd: new Date("2027-01-23T12:00:00Z") } });
    expect(await unpaidBills(["sub_1"])).toMatchObject({ count: 1, cents: 10300 });
    const r = await requestCancellationNow(input(), null, s, now);
    expect(r).toMatchObject({ ok: true, unpaidBills: 1 });
    expect(sent[0].html).toContain("unpaid bill");
    expect(sent[0].html).toContain("still collected");
  });

  it("validates the refund choice and the day, and changes nothing when it fails", async () => {
    expect(await requestCancellationNow(input({ refund: "" }), null, s, now)).toMatchObject({ ok: false });
    expect(await requestCancellationNow(input({ requestedOn: "soon" }), null, s, now)).toMatchObject({ ok: false });
    expect(await requestCancellationNow(input({ requestedOn: "2030-01-01" }), null, s, now)).toMatchObject({ ok: false });
    expect(await requestCancellationNow(input({ reason: "Because" }), null, s, now)).toMatchObject({ ok: false });
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(await db.offboarding.count()).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("doesn't open an offboarding when the client keeps another package", async () => {
    await db.clientSubscription.create({ data: { clientId, stripeSubscriptionId: "sub_2", status: "active" } });
    const r = await requestCancellationNow(input({ subscriptionId: "sub_1" }), null, s, now);
    expect(r).toMatchObject({ ok: true, offboarding: false });
    expect(await db.offboarding.count()).toBe(0);
    expect(sent).toHaveLength(0);
    // Cancelling the other one too makes the client leave altogether.
    const r2 = await requestCancellationNow(input({ subscriptionId: "sub_2" }), null, s, now);
    expect(r2).toMatchObject({ ok: true, offboarding: true });
    expect(await db.offboarding.count()).toBe(1);
  });

  it("cancelling immediately ends it now", async () => {
    const r = await requestCancellationNow(input({ when: "now" }), null, s, now);
    expect(r).toMatchObject({ ok: true, canceled: 1, offboarding: true });
    expect(stripe.subscriptions.cancel).toHaveBeenCalled();
  });

  it("\"Client is staying\" calls the offboarding off and takes back the scheduled cancellation", async () => {
    await requestCancellationNow(input(), null, s, now);
    const o = await db.offboarding.findFirstOrThrow();
    const r = await withdrawOffboarding(o.id, null, now, s);
    expect(r).toMatchObject({ ok: true, kept: 1, ended: 0 });
    expect(stripe.subscriptions.update.mock.calls[1][1]).toMatchObject({ cancel_at_period_end: false });
    const row = await db.clientSubscription.findFirstOrThrow({ where: { stripeSubscriptionId: "sub_1" } });
    expect(row).toMatchObject({ cancelAt: null, cancelRequestedAt: null });
    expect((await db.offboarding.findUniqueOrThrow({ where: { id: o.id } })).withdrawnAt).not.toBeNull();
  });

  it("\"Client is staying\" can't take back an immediate cancellation and says so", async () => {
    await requestCancellationNow(input({ when: "now" }), null, s, now);
    const o = await db.offboarding.findFirstOrThrow();
    expect(await withdrawOffboarding(o.id, null, now, s)).toMatchObject({ ok: true, kept: 0, ended: 1 });
  });

  it("leaves the offboarding open when Stripe can't take the cancellation back", async () => {
    await requestCancellationNow(input(), null, s, now);
    const o = await db.offboarding.findFirstOrThrow();
    stripe.subscriptions.update.mockRejectedValueOnce(new Error("boom"));
    expect(await withdrawOffboarding(o.id, null, now, s)).toMatchObject({ ok: false });
    expect((await db.offboarding.findUniqueOrThrow({ where: { id: o.id } })).withdrawnAt).toBeNull();
  });
});
