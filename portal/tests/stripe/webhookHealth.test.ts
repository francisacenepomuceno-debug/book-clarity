import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { HANDLED_EVENT_TYPES } from "@/stripe/webhook";
import { alertWebhookHealth, checkWebhookHealth, runWebhookHealth, STALE_HOURS } from "@/stripe/webhookHealth";
import { sendNotice } from "@/notify/send";
import { resetDb } from "../helpers/db";

const ghl = vi.hoisted(() => ({ upsert: vi.fn(), send: vi.fn() }));
vi.mock("@/ghl/client", () => ({ ghlConfigured: () => true, ghlUpsertContact: ghl.upsert, ghlSendMessage: ghl.send, ghlEnsureContactEmail: vi.fn(), GhlError: class extends Error {} }));

const NOW = new Date("2026-12-20T12:00:00Z");
const sec = (ms: number) => Math.floor(ms / 1000);
const ev = (id: string, ageHours: number, type = "invoice.paid", pending = 1) => ({ id, type, created: sec(NOW.getTime() - ageHours * 3600_000), pending_webhooks: pending });
const endpoint = (over: Partial<{ id: string; status: string; url: string; enabled_events: string[] }> = {}) => ({ id: "we_1", status: "enabled", url: "https://x.vercel.app/api/stripe/webhook", enabled_events: [...HANDLED_EVENT_TYPES], ...over });

function fake(events: ReturnType<typeof ev>[], endpoints = [endpoint()]) {
  const list = vi.fn(() => (async function* () { for (const e of events) yield e; })());
  return { api: { webhookEndpoints: { list: vi.fn(async () => ({ data: endpoints })) }, events: { list } } as unknown as Stripe, list };
}

beforeEach(async () => {
  await resetDb();
  await db.user.create({ data: { id: "o1", email: "owner@bc.test", name: "Owner One", role: "OWNER" } });
  await db.user.create({ data: { id: "s1", email: "super@bc.test", name: "Super Admin", role: "SUPER_ADMIN" } });
  await db.user.create({ data: { id: "a1", email: "admin@bc.test", name: "An Admin", role: "ADMIN" } });
  ghl.upsert.mockReset().mockResolvedValue("ct");
  ghl.send.mockReset().mockResolvedValue("m");
});

describe("checkWebhookHealth", () => {
  it("is healthy when the endpoint is on and subscribed, nothing is stuck, and young failures are left to Stripe's retries", async () => {
    const { api, list } = fake([ev("evt_new", 1), ev("evt_done", 100, "invoice.paid", 0)]);
    const h = await checkWebhookHealth({ stripe: api, now: NOW });
    expect(h).toMatchObject({ ok: true, problems: [], undelivered: 0, oldestUndeliveredHours: null, unprocessed: 0 });
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ delivery_success: false }));
  });

  it("flags events undelivered for six hours or more, with their kinds and the oldest age, and no client details", async () => {
    const { api } = fake([ev("a", STALE_HOURS + 1), ev("b", 30, "invoice.paid"), ev("c", 24 * 12, "invoice.paid"), ev("d", 50, "charge.refunded")]);
    const h = await checkWebhookHealth({ stripe: api, now: NOW });
    expect(h.ok).toBe(false);
    expect(h.undelivered).toBe(4);
    expect(h.oldestUndeliveredHours).toBe(24 * 12);
    const p = h.problems.find((x) => x.code === "undelivered")!;
    expect(p.text).toContain("4 events");
    expect(p.text).toContain("12 days");
    expect(p.text).toContain("invoice.paid ×3");
    expect(p.text).toContain("charge.refunded ×1");
  });

  it("flags a missing endpoint, a switched-off endpoint, and missing subscriptions", async () => {
    expect((await checkWebhookHealth({ stripe: fake([], []).api, now: NOW })).problems.map((p) => p.code)).toEqual(["no_endpoint"]);
    expect((await checkWebhookHealth({ stripe: fake([], [endpoint({ status: "disabled" })]).api, now: NOW })).problems.map((p) => p.code)).toEqual(["endpoint_disabled"]);
    const partial = await checkWebhookHealth({ stripe: fake([], [endpoint({ enabled_events: HANDLED_EVENT_TYPES.filter((t) => t !== "invoice.paid") })]).api, now: NOW });
    expect(partial.problems).toEqual([{ code: "missing_events", text: expect.stringContaining("invoice.paid") }]);
    // A wildcard subscription is fine.
    expect((await checkWebhookHealth({ stripe: fake([], [endpoint({ enabled_events: ["*"] })]).api, now: NOW })).ok).toBe(true);
    // Another site's endpoint doesn't count.
    expect((await checkWebhookHealth({ stripe: fake([], [endpoint({ url: "https://other.example/hook" })]).api, now: NOW })).problems.map((p) => p.code)).toEqual(["no_endpoint"]);
  });

  it("flags events the portal received but never finished, once they are 30 minutes old", async () => {
    await db.stripeEvent.create({ data: { id: "evt_stuck", type: "invoice.paid", receivedAt: new Date(NOW.getTime() - 45 * 60_000) } });
    await db.stripeEvent.create({ data: { id: "evt_fresh", type: "invoice.paid", receivedAt: new Date(NOW.getTime() - 5 * 60_000) } });
    await db.stripeEvent.create({ data: { id: "evt_done", type: "invoice.paid", receivedAt: new Date(NOW.getTime() - 99 * 60_000), processedAt: NOW } });
    const h = await checkWebhookHealth({ stripe: fake([]).api, now: NOW });
    expect(h.unprocessed).toBe(1);
    expect(h.problems.map((p) => p.code)).toEqual(["unprocessed"]);
  });
});

describe("alertWebhookHealth", () => {
  it("with the alert email cleared, emails each Owner and the Super Admin (not Admins), whether or not client notices are on, once a day per set of problems", async () => {
    await db.setting.upsert({ where: { key: "onboarding" }, create: { key: "onboarding", value: { alertEmail: "" } }, update: { value: { alertEmail: "" } } });
    await db.setting.update({ where: { key: "launch" }, data: { value: { noticesOn: false, checks: {} } } });
    const bad = await checkWebhookHealth({ stripe: fake([ev("a", 30)]).api, now: NOW });
    expect(await alertWebhookHealth(bad, NOW)).toEqual({ alerted: 2 });
    const mails = ghl.send.mock.calls.map((c) => c[0] as { emailTo?: string; subject: string; html: string });
    expect(mails.map((m) => m.emailTo).sort()).toEqual(["owner@bc.test", "super@bc.test"]);
    expect(mails[0].subject).toMatch(/Stripe payments may not be reaching the portal/);
    expect(mails[0].html).toContain("1 event Stripe could not deliver");
    expect(mails[0].html).toContain("https://dashboard.stripe.com/webhooks");
    expect((await db.notification.findFirstOrThrow()).kind).toBe("webhook_health");

    // The same problem later the same day is not sent again; the next day it is.
    expect(await alertWebhookHealth(bad, new Date(NOW.getTime() + 4 * 3600_000))).toEqual({ alerted: 0 });
    expect(await alertWebhookHealth(bad, new Date(NOW.getTime() + 24 * 3600_000))).toEqual({ alerted: 2 });
    // A different kind of problem the same day goes out at once.
    const other = await checkWebhookHealth({ stripe: fake([ev("a", 30)], [endpoint({ status: "disabled" })]).api, now: NOW });
    expect(await alertWebhookHealth(other, NOW)).toEqual({ alerted: 2 });
  });

  it("by default goes only to the company inbox, not to the Owners or the Super Admin, once a day", async () => {
    const bad = await checkWebhookHealth({ stripe: fake([ev("a", 30)]).api, now: NOW });
    expect(await alertWebhookHealth(bad, NOW)).toEqual({ alerted: 1 });
    expect(ghl.send.mock.calls.map((c) => (c[0] as { emailTo?: string }).emailTo)).toEqual(["info@book-clarity.com"]);
    expect(await alertWebhookHealth(bad, new Date(NOW.getTime() + 4 * 3600_000))).toEqual({ alerted: 0 });
    expect(await alertWebhookHealth(bad, new Date(NOW.getTime() + 24 * 3600_000))).toEqual({ alerted: 1 });
  });

  it("sends nothing when healthy", async () => {
    expect(await runWebhookHealth({ stripe: fake([]).api, now: NOW })).toMatchObject({ ok: true, alerted: 0 });
    expect(ghl.send).not.toHaveBeenCalled();
  });

  it("the staff flag only lifts the client-notices switch; client messages are still held when notices are off", async () => {
    await db.setting.update({ where: { key: "launch" }, data: { value: { noticesOn: false, checks: {} } } });
    const to = { name: "Pat", email: "pat@x.co" };
    expect(await sendNotice({ key: "k-client", kind: "t", to, email: { subject: "s", html: "<p>h</p>" } })).toBe("SKIPPED");
    expect(await sendNotice({ key: "k-staff", kind: "t", to, email: { subject: "s", html: "<p>h</p>" }, staff: true })).toBe("SENT");
  });
});
