import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resendFailedNotice, resendNoticesBulk } from "@/notify/resend";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const sent = vi.hoisted(() => ({ list: [] as { key: string; kind: string; clientId?: string; to: { email?: string | null; phone?: string | null }; email?: { subject: string; html: string }; sms?: string }[] }));
vi.mock("@/notify/send", () => ({
  sendNotice: vi.fn(async (n: (typeof sent.list)[number]) => {
    sent.list.push(n);
    const { db } = await import("@/lib/db");
    await db.notification.create({ data: { key: n.key, kind: n.kind, clientId: n.clientId ?? null, to: n.to.email ?? null, status: "SENT", channels: "email" } });
    return "SENT";
  }),
}));

const mk = (id: string, role: string) => ({ user: { id, email: `${id}@bc.test`, name: id, role, totpEnabled: true }, twoFactorVerified: true });
let clientId: string;
let failedId: string;

beforeEach(async () => {
  await resetDb();
  sent.list = [];
  for (const [id, role] of [["jose", "OWNER"], ["alex", "ADMIN"]]) await db.user.create({ data: { id, email: `${id}@bc.test`, name: id, role: role as never } });
  sessionRef.current = mk("jose", "OWNER");
  clientId = (await db.client.create({ data: { name: "Hubner LLC", email: "new@hubner.test", phone: "+15551230000" } })).id;
  failedId = (await db.notification.create({ data: { key: "upcoming:sub_1:1", kind: "upcoming_charge", clientId, to: "old@hubner.test", status: "FAILED", error: "email: DND is active for Email", subject: "Your payment is coming up", bodyHtml: "<p>Hi</p>", smsText: "Heads up" } })).id;
});

describe("resendFailedNotice", () => {
  it("sends the saved subject, email and text to the client's current contact details, with a fresh key", async () => {
    const r = await resendFailedNotice(failedId);
    expect(r).toMatchObject({ ok: true });
    expect(sent.list).toHaveLength(1);
    expect(sent.list[0]).toMatchObject({ kind: "upcoming_charge", clientId, to: { email: "new@hubner.test", phone: "+15551230000" }, email: { subject: "Your payment is coming up", html: "<p>Hi</p>" }, sms: "Heads up" });
    expect(sent.list[0].key).not.toBe("upcoming:sub_1:1");
    expect(await db.auditLog.count({ where: { action: "notice_resent" } })).toBe(1);
  });
  it("can't be resent twice once it went through", async () => {
    await resendFailedNotice(failedId);
    expect(await resendFailedNotice(failedId)).toMatchObject({ ok: false, error: expect.stringContaining("already resent") });
    expect(sent.list).toHaveLength(1);
  });
  it("is Owner only, failed messages only, and needs the saved text", async () => {
    sessionRef.current = mk("alex", "ADMIN");
    expect(await resendFailedNotice(failedId)).toMatchObject({ ok: false });
    sessionRef.current = mk("jose", "OWNER");
    const ok = await db.notification.create({ data: { key: "k2", kind: "x", status: "SENT", subject: "s", bodyHtml: "b" } });
    expect(await resendFailedNotice(ok.id)).toMatchObject({ ok: false, error: expect.stringContaining("failed") });
    const old = await db.notification.create({ data: { key: "k3", kind: "x", status: "FAILED" } });
    expect(await resendFailedNotice(old.id)).toMatchObject({ ok: false, error: expect.stringContaining("wasn't saved") });
    expect(sent.list).toHaveLength(0);
  });
  it("sends a staff notice that has no client to the address it was addressed to", async () => {
    const n = await db.notification.create({ data: { key: "k4", kind: "user_invite", to: "staff@bc.test", status: "FAILED", subject: "Welcome", bodyHtml: "<p>x</p>" } });
    expect(await resendFailedNotice(n.id)).toMatchObject({ ok: true });
    expect(sent.list[0].to.email).toBe("staff@bc.test");
  });
});

describe("resending messages that were not sent", () => {
  const skipped = (key: string) => db.notification.create({ data: { key, kind: "payment_receipt", clientId, to: "x@hubner.test", status: "SKIPPED", error: "Notices aren't turned on yet (Super Admin: Launch page)", subject: "Your receipt", bodyHtml: "<p>Thanks</p>" } });

  it("sends a Not sent message with the wording it had", async () => {
    const n = await skipped("receipt:in_1");
    expect(await resendFailedNotice(n.id)).toMatchObject({ ok: true });
    expect(sent.list[0]).toMatchObject({ kind: "payment_receipt", clientId, email: { subject: "Your receipt", html: "<p>Thanks</p>" } });
  });

  it("resends several at once, skips ones already resent, and counts them", async () => {
    const a = await skipped("receipt:in_a");
    const b = await skipped("receipt:in_b");
    await resendFailedNotice(a.id);
    const r = await resendNoticesBulk([a.id, b.id]);
    expect(r).toMatchObject({ ok: true, sent: 1, failed: 0, left: 0 });
    expect(sent.list).toHaveLength(2);
  });

  it("is Owner only", async () => {
    const n = await skipped("receipt:in_c");
    sessionRef.current = mk("alex", "ADMIN");
    expect(await resendNoticesBulk([n.id])).toMatchObject({ ok: false, sent: 0 });
    expect(sent.list).toHaveLength(0);
  });
});

