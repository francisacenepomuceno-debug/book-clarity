import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { messageLog } from "@/notify/log";
import { sendNotice } from "@/notify/send";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const as = (role: "OWNER" | "ADMIN") => { sessionRef.current = { user: { id: "u", email: "u@x.co", name: "U", role, totpEnabled: true }, twoFactorVerified: true }; };

beforeEach(async () => {
  await resetDb();
  as("OWNER");
});

describe("message log", () => {
  it("lists a message that wasn't sent, with the reason, and the client's company name", async () => {
    const c = await db.client.create({ data: { name: "Jane Doe", companyName: "Acme LLC", email: "jane@x.co" } });
    await db.setting.update({ where: { key: "launch" }, data: { value: { noticesOn: false, checks: {} } } });
    expect(await sendNotice({ key: "onboarding-invite:t1", kind: "onboarding-invite", clientId: c.id, to: { name: "Jane Doe", email: "jane@x.co" }, email: { subject: "s", html: "h" } })).toBe("SKIPPED");
    const log = await messageLog();
    expect(log.counts).toEqual({ SKIPPED: 1 });
    expect(log.rows[0]).toMatchObject({ kindLabel: "Onboarding invite", clientName: "Acme LLC", status: "SKIPPED" });
    expect(log.rows[0].why).toMatch(/Notices aren't turned on/);
    expect((await messageLog({ status: "SENT" })).rows).toEqual([]);
  });

  it("searches by client, recipient, subject, text and message type, and the counts follow the search", async () => {
    const a = await db.client.create({ data: { name: "Jane Doe", companyName: "Acme LLC", email: "jane@x.co" } });
    const b = await db.client.create({ data: { name: "Bob Roe", companyName: "Zeta Inc", email: "bob@z.co" } });
    await db.setting.update({ where: { key: "launch" }, data: { value: { noticesOn: false, checks: {} } } });
    await sendNotice({ key: "onboarding-invite:a", kind: "onboarding-invite", clientId: a.id, to: { name: "Jane Doe", email: "jane@x.co", phone: "6785550100" }, email: { subject: "Welcome aboard", html: "h" } });
    await sendNotice({ key: "price_increase:b", kind: "price_increase", clientId: b.id, to: { name: "Bob Roe", email: "bob@z.co" }, email: { subject: "Rates are changing", html: "h" } });
    const names = async (q: string) => (await messageLog({ q })).rows.map((r) => r.clientName);
    expect(await names("acme")).toEqual(["Acme LLC"]); // company
    expect(await names("bob@z")).toEqual(["Zeta Inc"]); // recipient / client email
    expect(await names("rates are")).toEqual(["Zeta Inc"]); // subject
    expect(await names("price increase")).toEqual(["Zeta Inc"]); // message type
    expect(await names("nothing like this")).toEqual([]);
    expect((await messageLog({ q: "acme" })).counts).toEqual({ SKIPPED: 1 });
    expect((await messageLog({ q: "acme" })).total).toBe(1);
    expect((await messageLog({ q: "acme", status: "SENT" })).rows).toEqual([]);
    expect((await messageLog({ q: "  " })).rows).toHaveLength(2);
  });

  it("is for Owners and Super Admin only", async () => {
    as("ADMIN");
    await expect(messageLog()).rejects.toThrow(/Forbidden|REDIRECT/);
  });
});

describe("message names", () => {
  it("reads naturally, including types that carry a day in their name", async () => {
    const { messageKindLabel } = await import("@/notify/log");
    expect(messageKindLabel("payment_failed_3")).toBe("Payment failed (day 3)");
    expect(messageKindLabel("contract-executed-staff")).toBe("Signed agreement copy (staff)");
    expect(messageKindLabel("something-new")).toBe("something-new");
  });
});
