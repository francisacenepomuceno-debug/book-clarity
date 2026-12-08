import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resendPaymentReminder } from "@/notify/payments";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const sent = vi.hoisted(() => ({ list: [] as { key: string; kind: string; to: { email?: string | null } }[] }));
vi.mock("@/notify/send", () => ({ sendNotice: vi.fn(async (n: (typeof sent.list)[number]) => { sent.list.push(n); return "SENT"; }) }));

const mk = (id: string, role: string) => ({ user: { id, email: `${id}@bc.test`, name: id, role, totpEnabled: true }, twoFactorVerified: true });
const now = new Date("2026-12-08T15:00:00Z");
const fakeStripe = (open: unknown[], customer = "cus_1") =>
  ({ subscriptions: { retrieve: async () => ({ customer }) }, invoices: { list: async () => ({ data: open }) } }) as never;
let clientId: string;

const openInvoice = (data: Record<string, unknown> = {}) =>
  db.invoice.create({ data: { stripeInvoiceId: `in_${Math.random()}`, clientId, status: "open", kind: "SUBSCRIPTION", subtotalCents: 40000, totalCents: 40000, amountPaidCents: 0, periodStart: now, periodEnd: now, firstFailedAt: new Date("2026-12-04T12:00:00Z"), ...data } });

beforeEach(async () => {
  await resetDb();
  sent.list = [];
  process.env.PORTAL_BASE_URL = "https://portal.test";
  for (const [id, role] of [["jose", "OWNER"], ["alex", "ADMIN"]]) await db.user.create({ data: { id, email: `${id}@bc.test`, name: id, role: role as never } });
  sessionRef.current = mk("jose", "OWNER");
  clientId = (await db.client.create({ data: { name: "Acme Creamery", email: "a@acme.test", stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1", status: "PAST_DUE" } })).id;
});

describe("resendPaymentReminder", () => {
  it("sends every time with a fresh key, and audits it", async () => {
    await openInvoice();
    expect(await resendPaymentReminder(clientId, now)).toMatchObject({ ok: true, sentTo: "a@acme.test" });
    await resendPaymentReminder(clientId, now);
    expect(sent.list).toHaveLength(2);
    expect(new Set(sent.list.map((n) => n.key)).size).toBe(2);
    expect(sent.list[0].kind).toBe("payment_reminder_manual");
    expect(await db.auditLog.count({ where: { action: "payment.reminder_resent" } })).toBe(2);
  });
  it("is for Owners only", async () => {
    await openInvoice();
    sessionRef.current = mk("alex", "ADMIN");
    expect(await resendPaymentReminder(clientId, now)).toMatchObject({ ok: false });
    expect(sent.list).toHaveLength(0);
  });
  it("refuses with nothing unpaid, a payment on its way, or a prepaid ACE client", async () => {
    expect(await resendPaymentReminder(clientId, now, null, fakeStripe([]))).toMatchObject({ ok: false, error: expect.stringContaining("no unpaid") });
    const inv = await openInvoice({ processingSince: now });
    expect(await resendPaymentReminder(clientId, now)).toMatchObject({ ok: false, error: expect.stringContaining("on its way") });
    await db.invoice.update({ where: { id: inv.id }, data: { processingSince: null } });
    await db.client.update({ where: { id: clientId }, data: { type: "ACE", acePrepaidUntil: new Date("2027-03-01") } });
    expect(await resendPaymentReminder(clientId, now)).toMatchObject({ ok: false });
    expect(sent.list).toHaveLength(0);
  });
});

describe("resendPaymentReminder for an invoice the portal doesn't have", () => {
  const stripeInv = { id: "in_x", amount_remaining: 35000, hosted_invoice_url: "https://pay.stripe.test/i/in_x" };

  it("sends Stripe's own invoice page, with wording that doesn't mention a new payment method", async () => {
    const r = await resendPaymentReminder(clientId, now, "sub_1", fakeStripe([stripeInv]));
    expect(r).toMatchObject({ ok: true });
    expect(sent.list).toHaveLength(1);
    expect(JSON.stringify(sent.list[0])).toContain("https://pay.stripe.test/i/in_x");
    expect(JSON.stringify(sent.list[0])).not.toContain("/pay/retry/");
  });
  it("refuses when Stripe has nothing open or the subscription is another customer's", async () => {
    expect(await resendPaymentReminder(clientId, now, "sub_1", fakeStripe([]))).toMatchObject({ ok: false, error: expect.stringContaining("no unpaid") });
    expect(await resendPaymentReminder(clientId, now, "sub_1", fakeStripe([stripeInv], "cus_other"))).toMatchObject({ ok: false });
    expect(sent.list).toHaveLength(0);
  });
});
