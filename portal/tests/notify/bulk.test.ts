import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { emailHtml, parseBulkCsv, parseCsv, previewBulk, sendBulk, sendBulkTest } from "@/notify/bulk";
import { previewAction, sendAction, testAction } from "@/app/send-message/actions";
import { verifyLink } from "@/lib/links";
import { resetDb } from "../helpers/db";

const ghl = vi.hoisted(() => ({
  configured: true,
  upsert: vi.fn(async () => "ct_1"),
  send: vi.fn(async (_m: unknown) => "msg"),
  ensure: vi.fn(async (id: string) => id),
}));
vi.mock("@/ghl/client", () => ({
  ghlConfigured: () => ghl.configured,
  ghlUpsertContact: ghl.upsert,
  ghlSendMessage: ghl.send,
  ghlEnsureContactEmail: ghl.ensure,
  GhlError: class extends Error {},
}));
const stripeSubs = vi.hoisted(() => ({ status: "active", missing: false }));
vi.mock("@/stripe/client", () => ({
  getStripe: () => ({ subscriptions: { retrieve: async (id: string) => { if (stripeSubs.missing) throw new Error("none"); return { id, status: stripeSubs.status }; } } }),
}));
const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const mk = (id: string, role: string) => ({ user: { id, email: `${id}@bc.test`, name: id, role, totpEnabled: true }, twoFactorVerified: true });

const turnNoticesOn = () => db.setting.upsert({ where: { key: "launch" }, create: { key: "launch", value: { noticesOn: true, checks: {} } }, update: { value: { noticesOn: true, checks: {} } } });

const CSV = [
  "Email,Company,Subject,Email text,Text message,Button label",
  'pat@acme.test,Acme Roofing,Your plan,"Hi Pat,\n\nYour price stays the same.\n\n- Plan: Growth\n- Billed: Jan 4",Hi Pat. Update your payment: {{update_link}},Update payment method',
  "nobody@nowhere.test,,Hello,Body text,,",
].join("\n");

beforeEach(async () => {
  await resetDb();
  ghl.configured = true;
  ghl.upsert.mockReset().mockResolvedValue("ct_1");
  ghl.send.mockReset().mockResolvedValue("msg");
  await db.user.create({ data: { id: "owner1", email: "owner1@bc.test", name: "owner1", role: "OWNER" } });
  await db.user.create({ data: { id: "admin1", email: "admin1@bc.test", name: "admin1", role: "ADMIN" } });
  sessionRef.current = mk("owner1", "OWNER");
  await db.client.create({ data: { id: "c_pat", name: "Pat Roe", companyName: "Acme Roofing", email: "Pat@Acme.test", phone: "+15550001111", status: "CURRENT", stripeCustomerId: "cus_pat" } });
});

describe("CSV reading", () => {
  it("keeps commas, quotes and line breaks inside quoted fields", () => {
    expect(parseCsv('a,b\n"x, ""y""","line1\nline2"\n')).toEqual([["a", "b"], ['x, "y"', "line1\nline2"]]);
  });

  it("maps columns by name, ignores case and column order, and flags missing required fields", () => {
    const ok = parseBulkCsv("Subject,EMAIL,Email Text\nHi,A@B.test,Body");
    expect(ok.errors).toEqual([]);
    expect(ok.rows[0]).toMatchObject({ email: "a@b.test", subject: "Hi", emailText: "Body" });
    expect(parseBulkCsv("Email,Subject\nx@y.test,Hi").errors[0]).toMatch(/Missing column/);
    expect(parseBulkCsv("Email,Subject,Email text\n,Hi,Body").errors[0]).toMatch(/Line 2/);
  });
});

describe("email body", () => {
  it("escapes HTML, makes paragraphs and lists, and adds the button", () => {
    const html = emailHtml("Hi <b>Pat</b>\n\n- one\n- two", { label: "Update", url: "https://p.test/pay/update/x.y" });
    expect(html).toContain("Hi &lt;b&gt;Pat&lt;/b&gt;");
    expect(html).toContain("<li>one</li><li>two</li>");
    expect(html).toContain('href="https://p.test/pay/update/x.y"');
  });
});

describe("preview", () => {
  it("matches a client by email ignoring case, and flags an unknown address and a duplicate", async () => {
    const { rows } = parseBulkCsv(CSV + "\npat@acme.test,,Again,Body,,");
    const items = await previewBulk(rows);
    expect(items[0]).toMatchObject({ clientId: "c_pat", clientName: "Acme Roofing", willEmail: true, willSms: true, problem: null });
    expect(items[1].problem).toMatch(/No active client/);
    expect(items[2].problem).toMatch(/twice/);
  });

  it("picks the record whose company matches when several clients share an email", async () => {
    await db.client.create({ data: { id: "c_two", name: "Pat Roe", companyName: "Acme Siding", email: "pat@acme.test", status: "CURRENT" } });
    const { rows } = parseBulkCsv("Email,Company,Subject,Email text\npat@acme.test,Siding,Hi,Body");
    const [it] = await previewBulk(rows);
    expect(it.clientId).toBe("c_two");
    expect(it.note).toMatch(/2 client records/);
  });

  it("skips ended clients, and a button needs a Stripe customer", async () => {
    await db.client.update({ where: { id: "c_pat" }, data: { endedAt: new Date() } });
    await db.client.create({ data: { id: "c_ns", name: "No Stripe", email: "ns@acme.test", status: "CURRENT" } });
    const { rows } = parseBulkCsv("Email,Subject,Email text,Button label\npat@acme.test,Hi,Body,Go\nns@acme.test,Hi,Body,Go");
    const items = await previewBulk(rows);
    expect(items[0].problem).toMatch(/No active client/);
    expect(items[1].problem).toMatch(/no payment link/i);
  });
});

describe("sending", () => {
  it("sends through GHL with the client's own working payment link in the button and the text", async () => {
    await turnNoticesOn();
    const { rows } = parseBulkCsv(CSV);
    const out = await sendBulk("jan-test", rows);
    expect(out.map((o) => o.result)).toEqual(["SENT", "NOT_SENT"]);
    const calls = ghl.send.mock.calls.map((c) => c[0] as { type: string; html?: string; message?: string; emailTo?: string });
    const email = calls.find((c) => c.type === "Email")!;
    const sms = calls.find((c) => c.type === "SMS")!;
    expect(email.emailTo).toBe("Pat@Acme.test");
    const link = email.html!.match(/href="([^"]*\/pay\/update\/[^"]+)"/)![1];
    expect(verifyLink("update-payment", link.split("/pay/update/")[1])).toBe("c_pat");
    expect(sms.message).toContain(link);
    expect(sms.message).not.toContain("{{update_link}}");
    const n = await db.notification.findUniqueOrThrow({ where: { key: "bulk:jan-test:c_pat" } });
    expect(n.status).toBe("SENT");
    expect(n.kind).toBe("bulk_message");
  });

  it("never sends the same batch to the same client twice", async () => {
    await turnNoticesOn();
    const { rows } = parseBulkCsv(CSV);
    await sendBulk("jan-test", rows);
    ghl.send.mockClear();
    const again = await sendBulk("jan-test", rows);
    expect(again[0].result).toBe("DUPLICATE");
    expect(ghl.send).not.toHaveBeenCalled();
    ghl.send.mockClear();
    expect((await sendBulk("jan-test-2", rows))[0].result).toBe("SENT");
  });
});

describe("send page actions", () => {
  const fd = (o: Record<string, string>) => { const f = new FormData(); Object.entries(o).forEach(([k, v]) => f.set(k, v)); return f; };

  it("refuses an Admin for both preview and send", async () => {
    sessionRef.current = mk("admin1", "ADMIN");
    await turnNoticesOn();
    expect((await previewAction({}, fd({ csv: CSV }))).error).toMatch(/Only Owners/);
    expect((await sendAction({}, fd({ csv: CSV, batch: "jan-test", confirm: "yes" }))).error).toMatch(/Only Owners/);
    expect(ghl.send).not.toHaveBeenCalled();
  });

  it("previews without sending or recording anything", async () => {
    await turnNoticesOn();
    const r = await previewAction({}, fd({ csv: CSV }));
    expect(r.items).toHaveLength(2);
    expect(ghl.send).not.toHaveBeenCalled();
    expect(await db.notification.count()).toBe(0);
  });

  it("needs the confirm box and a valid batch name", async () => {
    await turnNoticesOn();
    expect((await sendAction({}, fd({ csv: CSV, batch: "jan-test" }))).error).toMatch(/Tick the box/);
    expect((await sendAction({}, fd({ csv: CSV, batch: "x", confirm: "yes" }))).error).toMatch(/short name/);
    expect(ghl.send).not.toHaveBeenCalled();
  });

  it("refuses while client notices are off and records nothing, so nothing is lost as skipped", async () => {
    await db.setting.update({ where: { key: "launch" }, data: { value: { noticesOn: false, checks: {} } } });
    const r = await sendAction({}, fd({ csv: CSV, batch: "jan-test", confirm: "yes" }));
    expect(r.error).toMatch(/notices are off/i);
    expect(await db.notification.count()).toBe(0);
    ghl.configured = false;
    await turnNoticesOn();
    expect((await sendAction({}, fd({ csv: CSV, batch: "jan-test", confirm: "yes" }))).error).toMatch(/GHL is not configured/);
  });

  it("sends for an Owner and writes one audit entry with the totals", async () => {
    await turnNoticesOn();
    const r = await sendAction({}, fd({ csv: CSV, batch: "jan-test", confirm: "yes" }));
    expect(r.outcomes?.map((o) => o.result)).toEqual(["SENT", "NOT_SENT"]);
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "bulk_message_sent" } });
    expect(audit.after).toMatchObject({ total: 2, sent: 1, notSent: 1 });
  });
});

describe("held clients", () => {
  it("never sends to a client who is onboarding, whose onboarding is unfinished, or who is an ACE client", async () => {
    await turnNoticesOn();
    await db.client.update({ where: { id: "c_pat" }, data: { status: "ONBOARDING" } });
    const rows = parseBulkCsv("Email,Subject,Email text\npat@acme.test,Hi,Body").rows;
    let items = await previewBulk(rows);
    expect(items[0].problem).toMatch(/still onboarding/);
    await db.client.update({ where: { id: "c_pat" }, data: { status: "PREPAID_ACE" } });
    items = await previewBulk(rows);
    expect(items[0].problem).toMatch(/ACE client/);
    await db.client.update({ where: { id: "c_pat" }, data: { status: "CURRENT" } });
    await db.onboarding.create({ data: { clientId: "c_pat" } });
    items = await previewBulk(rows);
    expect(items[0].problem).toMatch(/onboarding is not finished/);
    const out = await sendBulk("held", rows);
    expect(out[0].result).toBe("NOT_SENT");
    expect(ghl.send).not.toHaveBeenCalled();
  });
});

describe("long batches", () => {
  it("stops starting new messages at the time limit and says so, then a second run sends the rest", async () => {
    await turnNoticesOn();
    await db.client.create({ data: { id: "c_two", name: "Sam Lee", email: "sam@acme.test", status: "CURRENT", stripeCustomerId: "cus_two" } });
    const rows = parseBulkCsv("Email,Subject,Email text\npat@acme.test,Hi,Body\nsam@acme.test,Hi,Body").rows;
    const cut = await sendBulk("long", rows, { budgetMs: -1 });
    expect(cut.map((o) => o.result)).toEqual(["NOT_SENT", "NOT_SENT"]);
    expect(cut[0].detail).toMatch(/time limit/);
    expect(ghl.send).not.toHaveBeenCalled();
    const full = await sendBulk("long", rows);
    expect(full.map((o) => o.result)).toEqual(["SENT", "SENT"]);
  });

  it("does not repeat a message whose earlier attempt was cut off mid-send, and says to check", async () => {
    await turnNoticesOn();
    await db.notification.create({ data: { key: "bulk:cut:c_pat", kind: "bulk_message", clientId: "c_pat", status: "PENDING", createdAt: new Date(Date.now() - 30 * 60_000) } });
    const out = await sendBulk("cut", parseBulkCsv("Email,Subject,Email text\npat@acme.test,Hi,Body").rows);
    expect(out[0].result).toBe("NOT_SENT");
    expect(out[0].detail).toMatch(/cut off/);
    expect(ghl.send).not.toHaveBeenCalled();
  });
});

describe("per-account buttons", () => {
  it("a client's own button saves the method on their subscription when they have one", async () => {
    await turnNoticesOn();
    await db.client.update({ where: { id: "c_pat" }, data: { stripeSubscriptionId: "sub_PATPAT000001" } });
    await sendBulk("acct", parseBulkCsv(CSV).rows);
    const email = ghl.send.mock.calls.map((c) => c[0] as { type: string; html?: string }).find((c) => c.type === "Email")!;
    const link = email.html!.match(/href="([^"]*\/pay\/[^"]+)"/)![1];
    expect(link).toContain("/pay/method/");
    expect(verifyLink("sub-payment", link.split("/pay/method/")[1])).toBe("sub_PATPAT000001");
  });

  it("extra named buttons become one button per account, each for its own subscription", async () => {
    await turnNoticesOn();
    const text = "Hi Pat,\n\nAcme Roofing:\n\n{{button:Update Acme Roofing|sub_ACMEACME0001}}\n\nAcme Siding:\n\n{{button:Update Acme Siding|sub_SIDESIDE0002}}\n\nThanks";
    const rows = parseBulkCsv(`Email,Subject,Email text\npat@acme.test,Hi,"${text}"`).rows;
    const [item] = await previewBulk(rows);
    expect(item.problem).toBeNull();
    expect(item.note).toMatch(/sub_ACMEACME0001/);
    await sendBulk("multi", rows);
    const html = (ghl.send.mock.calls[0][0] as { html: string }).html;
    const links = [...html.matchAll(/href="([^"]*\/pay\/method\/[^"]+)"/g)].map((m) => verifyLink("sub-payment", m[1].split("/pay/method/")[1]));
    expect(links).toEqual(["sub_ACMEACME0001", "sub_SIDESIDE0002"]);
    expect(html).toContain("Update Acme Siding");
    expect(html).not.toContain("{{button");
  });

  it("flags a mistyped, missing or cancelled subscription in the preview, and sends nothing for it", async () => {
    const mk = (id: string) => parseBulkCsv(`Email,Subject,Email text\npat@acme.test,Hi,"Hi {{button:Go|${id}}}"`).rows;
    expect((await previewBulk(mk("nope")))[0].problem).toMatch(/not a subscription id/);
    stripeSubs.missing = true;
    expect((await previewBulk(mk("sub_MISSING00001")))[0].problem).toMatch(/not found/);
    stripeSubs.missing = false;
    stripeSubs.status = "canceled";
    expect((await previewBulk(mk("sub_CANCELED0001")))[0].problem).toMatch(/canceled/);
    stripeSubs.status = "active";
  });
});

describe("test send", () => {
  const fd = (o: Record<string, string>) => { const f = new FormData(); Object.entries(o).forEach(([k, v]) => f.set(k, v)); return f; };

  it("emails only the signed-in Owner, marked [TEST], and never the client", async () => {
    const r = await testAction({}, fd({ csv: CSV }));
    expect(r.ok).toMatch(/owner1@bc\.test/);
    const msgs = ghl.send.mock.calls.map((c) => c[0] as { type: string; subject?: string; emailTo?: string });
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ type: "Email", subject: "[TEST] Your plan", emailTo: "owner1@bc.test" });
    expect(ghl.upsert).toHaveBeenCalledWith(expect.objectContaining({ email: "owner1@bc.test" }));
    expect((await db.client.findUniqueOrThrow({ where: { id: "c_pat" } })).ghlContactId).toBeNull();
  });

  it("is refused for an Admin and when notices are off", async () => {
    sessionRef.current = mk("admin1", "ADMIN");
    expect((await testAction({}, fd({ csv: CSV }))).error).toMatch(/Only Owners/);
    sessionRef.current = mk("owner1", "OWNER");
    await db.setting.update({ where: { key: "launch" }, data: { value: { noticesOn: false, checks: {} } } });
    expect((await testAction({}, fd({ csv: CSV }))).error).toMatch(/notices are off/i);
    expect(ghl.send).not.toHaveBeenCalled();
  });

  it("reports when no row is ready", async () => {
    expect(await sendBulkTest(parseBulkCsv("Email,Subject,Email text\nnobody@x.test,Hi,Body").rows, { id: "owner1", name: "o", email: "o@bc.test" })).toBe("NO_ROW");
  });
});
