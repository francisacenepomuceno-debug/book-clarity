import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { sendNotice } from "@/notify/send";
import { resetDb } from "../helpers/db";

const ghl = vi.hoisted(() => ({
  configured: true,
  upsert: vi.fn(async () => "ct_1"),
  send: vi.fn(async () => "msg"),
  ensure: vi.fn(async (id: string) => id),
}));
vi.mock("@/ghl/client", () => ({
  ghlConfigured: () => ghl.configured,
  ghlUpsertContact: ghl.upsert,
  ghlSendMessage: ghl.send,
  ghlEnsureContactEmail: ghl.ensure,
  GhlError: class extends Error {},
}));

let clientId: string;
const notice = (over: Record<string, unknown> = {}) => ({
  key: "k1",
  kind: "test",
  clientId,
  to: { name: "Acme", email: "a@acme.test", phone: "+15550000000" },
  email: { subject: "Hello", html: "<p>Hi</p>" },
  sms: "Hi",
  ...over,
});

beforeEach(async () => {
  await resetDb();
  ghl.configured = true;
  ghl.upsert.mockReset().mockResolvedValue("ct_1");
  ghl.send.mockReset().mockResolvedValue("msg");
  ghl.ensure.mockReset().mockImplementation(async (id: string) => id);
  clientId = (await db.client.create({ data: { name: "Acme", email: "a@acme.test" } })).id;
});

describe("sendNotice", () => {
  it("uses the contact that already has the email when GHL won't duplicate it, and remembers that contact", async () => {
    await db.client.update({ where: { id: clientId }, data: { ghlContactId: "ct_info" } });
    ghl.send.mockRejectedValueOnce(new Error('GHL (400): {"canonicalCode":"CONVERSATIONS_MSG_INVALID_EMAILTO"}'));
    ghl.ensure.mockResolvedValue("ct_owner");
    expect(await sendNotice(notice({ to: { name: "Acme", email: "a@acme.test", phone: "+15550000000", ghlContactId: "ct_info" } }))).toBe("SENT");
    expect(ghl.send).toHaveBeenCalledWith(expect.objectContaining({ contactId: "ct_owner", type: "Email", emailTo: "a@acme.test" }));
    expect(ghl.send).toHaveBeenCalledWith(expect.objectContaining({ contactId: "ct_owner", type: "SMS" }));
    expect((await db.client.findUnique({ where: { id: clientId } }))?.ghlContactId).toBe("ct_owner");
  });

  it("retries with the address in lower case when GHL refuses one typed with capitals", async () => {
    ghl.send.mockRejectedValueOnce(new Error('GHL /conversations/messages failed (400): {"message":"Cannot send message as emailTo is not under contact\'s primary or additional emails","canonicalCode":"CONVERSATIONS_MSG_INVALID_EMAILTO"}'));
    expect(await sendNotice(notice({ to: { name: "Acme", email: "Jo.Owner@Acme.test" }, sms: undefined }))).toBe("SENT");
    expect(ghl.send).toHaveBeenNthCalledWith(1, expect.objectContaining({ emailTo: "Jo.Owner@Acme.test" }));
    expect(ghl.send).toHaveBeenLastCalledWith(expect.objectContaining({ type: "Email", emailTo: "jo.owner@acme.test" }));
  });

  it("adds the portal's email to the GHL contact and retries when GHL says it isn't on the contact", async () => {
    ghl.send.mockRejectedValueOnce(new Error('GHL /conversations/messages failed (400): {"canonicalCode":"CONVERSATIONS_MSG_INVALID_EMAILTO"}'));
    expect(await sendNotice(notice({ to: { name: "Acme", email: "a@acme.test" }, sms: undefined }))).toBe("SENT");
    expect(ghl.ensure).toHaveBeenCalledWith("ct_1", "a@acme.test");
    expect(ghl.send).toHaveBeenCalledTimes(2);
    expect(ghl.send).toHaveBeenLastCalledWith(expect.objectContaining({ type: "Email", emailTo: "a@acme.test" }));
  });

  it("doesn't retry other GHL errors", async () => {
    ghl.send.mockRejectedValue(new Error("GHL /conversations/messages failed (500): boom"));
    expect(await sendNotice(notice({ sms: undefined }))).toBe("FAILED");
    expect(ghl.ensure).not.toHaveBeenCalled();
  });

  it("addresses the email to the portal's email even when the GHL contact was matched earlier", async () => {
    await db.client.update({ where: { id: clientId }, data: { ghlContactId: "ct_existing" } });
    expect(await sendNotice(notice({ to: { name: "Acme", email: "a@acme.test", phone: "+15550000000", ghlContactId: "ct_existing" } }))).toBe("SENT");
    expect(ghl.send).toHaveBeenCalledWith(expect.objectContaining({ contactId: "ct_existing", type: "Email", emailTo: "a@acme.test" }));
    expect(ghl.send).toHaveBeenCalledWith(expect.objectContaining({ type: "SMS" }));
  });

  it("sends email and SMS once per key and remembers the GHL contact", async () => {
    expect(await sendNotice(notice())).toBe("SENT");
    expect(ghl.send).toHaveBeenCalledTimes(2);
    expect(await sendNotice(notice())).toBe("DUPLICATE");
    expect(ghl.send).toHaveBeenCalledTimes(2);
    expect((await db.client.findUniqueOrThrow({ where: { id: clientId } })).ghlContactId).toBe("ct_1");
    expect(await db.notification.findUniqueOrThrow({ where: { key: "k1" } })).toMatchObject({ status: "SENT", channels: "email,sms" });
  });

  it("keeps what was sent so staff can read it on the Messages page, even for messages that were skipped", async () => {
    expect(await sendNotice(notice())).toBe("SENT");
    expect(await db.notification.findUniqueOrThrow({ where: { key: "k1" } })).toMatchObject({ subject: "Hello", bodyHtml: expect.stringContaining("brand/book-clarity-logo.png"), smsText: "Hi" });
    ghl.configured = false;
    expect(await sendNotice(notice({ key: "k2", email: { subject: "Later", html: "<p>Later</p>" }, sms: undefined }))).toBe("SKIPPED");
    expect(await db.notification.findUniqueOrThrow({ where: { key: "k2" } })).toMatchObject({ subject: "Later", bodyHtml: expect.stringMatching(/<p>Later<\/p>$/), smsText: null });
  });

  it("is skipped, not thrown, when GHL isn't configured", async () => {
    ghl.configured = false;
    expect(await sendNotice(notice())).toBe("SKIPPED");
    expect(ghl.send).not.toHaveBeenCalled();
    expect((await db.notification.findUniqueOrThrow({ where: { key: "k1" } })).error).toMatch(/not configured/);
  });

  it("a GHL failure is logged and retried once, then given up", async () => {
    ghl.send.mockRejectedValue(new Error("GHL 500"));
    expect(await sendNotice(notice())).toBe("FAILED");
    expect(await sendNotice(notice())).toBe("FAILED");
    expect(await sendNotice(notice())).toBe("DUPLICATE");
    expect((await db.notification.findUniqueOrThrow({ where: { key: "k1" } })).attempts).toBe(2);
  });

  it("phone only → SMS only; no contact details → skipped", async () => {
    expect(await sendNotice(notice({ key: "sms-only", to: { name: "Acme", phone: "+15550000000" } }))).toBe("SENT");
    expect(ghl.send).toHaveBeenCalledTimes(1);
    expect((ghl.send.mock.calls[0] as unknown[])[0]).toMatchObject({ type: "SMS" });
    expect(await sendNotice(notice({ key: "none", to: { name: "Acme" } }))).toBe("SKIPPED");
    expect((await db.notification.findUniqueOrThrow({ where: { key: "none" } })).error).toMatch(/no contact details/);
  });
});
