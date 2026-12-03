import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { canEditDetails, updateClientDetails } from "@/clients/details";
import { resendOnboardingLink } from "@/onboarding/start";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const as = (role: string) => (sessionRef.current = { user: { id: "u1", email: "u@bc.test", name: "U", role, totpEnabled: true }, twoFactorVerified: true });

const update = vi.fn(async (..._a: unknown[]) => ({}));
const stripe = { customers: { update } } as never;

beforeEach(async () => {
  await resetDb();
  update.mockClear();
  process.env.GHL_API_TOKEN = "";
  await db.user.create({ data: { id: "u1", email: "u@bc.test", name: "U", role: "OWNER" } });
  as("OWNER");
});

describe("editing a client's details", () => {
  it("fixes a new client's email before they're in Stripe, clears the old GHL contact, and audits it", async () => {
    const c = await db.client.create({ data: { name: "Test Person", email: "typo@x.co", ghlContactId: "g1", status: "ONBOARDING" } });
    const r = await updateClientDetails(c.id, { name: "Test  Person", email: " New@X.co ", phone: "555", companyName: "Acme" }, stripe);
    expect(r).toEqual({ ok: true, emailChanged: true });
    expect(update).not.toHaveBeenCalled();
    expect(await db.client.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ name: "Test Person", email: "new@x.co", phone: "555", companyName: "Acme", ghlContactId: null });
    expect((await db.auditLog.findFirstOrThrow({ where: { action: "client_details_changed" } })).before).toMatchObject({ email: "typo@x.co" });
  });

  it("updates Stripe first, then every company on the same Stripe account (company names stay separate)", async () => {
    const a = await db.client.create({ data: { name: "Ivan", email: "i@x.co", stripeCustomerId: "cus_I", companyName: "A" } });
    const b = await db.client.create({ data: { name: "Ivan", email: "i@x.co", stripeCustomerId: "cus_I", companyName: "B" } });
    expect((await updateClientDetails(a.id, { name: "Ivan S", email: "ivan@y.co", phone: "", companyName: "A Inc" }, stripe)).ok).toBe(true);
    expect(update).toHaveBeenCalledWith("cus_I", { name: "Ivan S", email: "ivan@y.co", phone: "" });
    expect(await db.client.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ name: "Ivan S", email: "ivan@y.co", companyName: "B" });
    expect((await db.client.findUniqueOrThrow({ where: { id: a.id } })).companyName).toBe("A Inc");
  });

  it("changes nothing if Stripe refuses", async () => {
    update.mockRejectedValueOnce(new Error("boom"));
    const a = await db.client.create({ data: { name: "Ivan", email: "i@x.co", stripeCustomerId: "cus_I" } });
    const r = await updateClientDetails(a.id, { name: "Ivan", email: "new@y.co" }, stripe);
    expect(r.ok).toBe(false);
    expect((await db.client.findUniqueOrThrow({ where: { id: a.id } })).email).toBe("i@x.co");
  });

  it("rejects a bad email; Admins can edit only clients not yet in Stripe", async () => {
    const c = await db.client.create({ data: { name: "T", email: "t@x.co" } });
    const s = await db.client.create({ data: { name: "S", email: "s@x.co", stripeCustomerId: "cus_S" } });
    expect((await updateClientDetails(c.id, { name: "T", email: "nope" }, stripe)).ok).toBe(false);
    as("ADMIN");
    expect(canEditDetails("ADMIN", c)).toBe(true);
    expect(canEditDetails("ADMIN", s)).toBe(false);
    expect((await updateClientDetails(c.id, { name: "T", email: "t2@x.co" }, stripe)).ok).toBe(true);
    expect((await updateClientDetails(s.id, { name: "S", email: "s2@x.co" }, stripe)).ok).toBe(false);
  });
});

describe("resending the onboarding link", () => {
  async function pending() {
    const c = await db.client.create({ data: { name: "Test", email: "t@x.co", status: "ONBOARDING" } });
    return db.onboarding.create({ data: { clientId: c.id } });
  }

  it("is its own notice every time, even after the first invite was skipped; reports why it wasn't sent", async () => {
    const o = await pending();
    await db.notification.create({ data: { key: `onboarding-invite:${o.id}`, kind: "onboarding-invite", status: "SKIPPED", to: "t@x.co" } });
    const r = await resendOnboardingLink(o.id);
    expect(r.ok).toBe(false); // GHL isn't configured in tests, so it is recorded as skipped, with the reason
    if (!r.ok) expect(r.error).toContain("GHL not configured");
    const again = await resendOnboardingLink(o.id);
    expect(again.ok).toBe(false);
    expect(await db.notification.count({ where: { key: { startsWith: `onboarding-invite:${o.id}:resend:` } } })).toBe(2);
  });

  it("uses the intake wording (and kind) when the client is on the intake step", async () => {
    const c = await db.client.create({ data: { name: "Test", email: "t@x.co", status: "ONBOARDING", type: "ACE" } });
    const o = await db.onboarding.create({ data: { clientId: c.id, details: { x: 1 }, signedAt: new Date() } });
    await resendOnboardingLink(o.id);
    const n = await db.notification.findMany();
    expect(n).toHaveLength(1);
    expect(n[0].kind).toBe("onboarding-intake");
    expect(n[0].key.startsWith(`onboarding-intake:${o.id}:resend:`)).toBe(true);
    // earlier steps keep the welcome wording
    const early = await pending();
    await resendOnboardingLink(early.id);
    expect(await db.notification.count({ where: { key: { startsWith: `onboarding-invite:${early.id}:resend:` } } })).toBe(1);
  });

  it("won't resend once onboarding is finished", async () => {
    const o = await pending();
    await db.onboarding.update({ where: { id: o.id }, data: { completedAt: new Date() } });
    expect((await resendOnboardingLink(o.id)).ok).toBe(false);
  });
});
