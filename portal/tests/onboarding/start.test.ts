import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { nextStep } from "@/domain/onboarding";
import { onboardingLink, onboardingIdFromToken, startOnboarding } from "@/onboarding/start";
import { templates } from "@/notify/templates";
import { resetDb } from "../helpers/db";

const ghl = vi.hoisted(() => ({ upsert: vi.fn(), send: vi.fn() }));
vi.mock("@/ghl/client", () => ({ ghlConfigured: () => true, ghlUpsertContact: ghl.upsert, ghlSendMessage: ghl.send, GhlError: class extends Error {} }));
const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const as = (role: string) => (sessionRef.current = { user: { id: "u1", email: "u@x.co", name: "U", role, totpEnabled: true }, twoFactorVerified: true });

const base = { packageId: null, details: null, signedAt: null, feePaidAt: null, intakeAt: null, callBookedAt: null, completedAt: null };

describe("nextStep", () => {
  it("walks a Direct client through every step", () => {
    const d = new Date();
    expect(nextStep(base, "DIRECT")).toBe("package");
    expect(nextStep({ ...base, packageId: "p" }, "DIRECT")).toBe("details");
    expect(nextStep({ ...base, packageId: "p", details: {} }, "DIRECT")).toBe("contract");
    expect(nextStep({ ...base, packageId: "p", details: {}, signedAt: d }, "DIRECT")).toBe("intake");
    expect(nextStep({ ...base, packageId: "p", details: {}, signedAt: d, intakeAt: d }, "DIRECT")).toBe("payment");
    expect(nextStep({ ...base, packageId: "p", details: {}, signedAt: d, intakeAt: d, feePaidAt: d }, "DIRECT")).toBe("call");
    expect(nextStep({ ...base, packageId: "p", details: {}, signedAt: d, feePaidAt: d, intakeAt: d, callBookedAt: d }, "DIRECT")).toBe("held");
    expect(nextStep({ ...base, packageId: "p", details: {}, signedAt: d, feePaidAt: d, intakeAt: d, callBookedAt: d, callHeldAt: d }, "DIRECT")).toBe("quickbooks");
    expect(nextStep({ ...base, packageId: "p", details: {}, signedAt: d, feePaidAt: d, intakeAt: d, callBookedAt: d, callHeldAt: d, quickbooksDoneAt: d }, "DIRECT")).toBe("done");
  });
  it("ACE clients skip the package and payment", () => {
    const d = new Date();
    expect(nextStep({ ...base, packageId: "p" }, "ACE")).toBe("details");
    expect(nextStep({ ...base, packageId: "p", details: {}, signedAt: d }, "ACE")).toBe("intake");
  });
});

describe("startOnboarding", () => {
  beforeEach(async () => {
    await resetDb();
    ghl.upsert.mockReset().mockResolvedValue("ct");
    ghl.send.mockReset().mockResolvedValue("m");
    process.env.PORTAL_BASE_URL = "https://portal.test";
  });

  it("Admins start a client and the invite is sent once", async () => {
    as("ADMIN");
    const r = await startOnboarding({ name: "Acme LLC", email: "a@acme.co", type: "DIRECT" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.url).toMatch(/^https:\/\/portal\.test\/onboard\//);
    const o = await db.onboarding.findUniqueOrThrow({ where: { id: r.onboardingId }, include: { client: true } });
    expect(o.client).toMatchObject({ name: "Acme LLC", email: "a@acme.co", type: "DIRECT", status: "ONBOARDING" });
    expect(o.createdById).toBe("u1");
    expect(onboardingIdFromToken(r.url.split("/onboard/")[1])).toBe(o.id);
    expect(onboardingIdFromToken(r.url.split("/onboard/")[1] + "x")).toBeNull();
    expect(onboardingLink(o.id, "https://p")).toMatch(/^https:\/\/p\/onboard\//);
    const notes = await db.notification.findMany();
    expect(notes.map((n) => n.key)).toEqual([`onboarding-invite:${o.id}`]);
  });

  it("pre-selects a package and validates input", async () => {
    as("OWNER");
    const p = await db.package.create({ data: { name: "Growth", monthlyPriceCents: 65000, onboardingFeeCents: 50000, stripePriceId: "price_g" } });
    const r = await startOnboarding({ name: "B", email: "b@x.co", type: "DIRECT", packageId: p.id });
    expect(r.ok).toBe(true);
    if (r.ok) expect(await db.onboarding.findUniqueOrThrow({ where: { id: r.onboardingId } })).toMatchObject({ packageId: p.id, monthlyCents: 65000, onboardingFeeCents: 50000 });
    expect((await startOnboarding({ name: "", email: "b@x.co", type: "DIRECT" })).ok).toBe(false);
    expect((await startOnboarding({ name: "C", email: "not-an-email", type: "DIRECT" })).ok).toBe(false);
  });

  it("a Custom package needs a monthly price", async () => {
    as("OWNER");
    const p = await db.package.create({ data: { name: "Enterprise Custom", monthlyPriceCents: 0, onboardingFeeCents: 100000, isCustom: true, stripePriceId: "price_c" } });
    expect((await startOnboarding({ name: "C", email: "c@x.co", type: "DIRECT", packageId: p.id })).ok).toBe(false);
    expect((await startOnboarding({ name: "C", email: "c@x.co", type: "DIRECT", packageId: p.id, customMonthlyCents: 250000 })).ok).toBe(true);
  });

  it("people without onboarding access can't start one", async () => {
    sessionRef.current = null;
    await expect(startOnboarding({ name: "A", email: "a@x.co", type: "DIRECT" })).rejects.toThrow(/REDIRECT:\/login/);
  });

  it("ACE: the invite leaves out the onboarding fee, and the client takes a slot before anything is sent", async () => {
    as("OWNER");
    const p = await db.package.create({ data: { name: "Essentials", monthlyPriceCents: 40000, onboardingFeeCents: 50000 } });
    const b = await db.aceBatch.create({ data: { purchasedAt: new Date("2026-11-01"), totalCents: 1, createdById: "u", paidAt: new Date("2026-11-02") } });
    await db.aceSlot.create({ data: { batchId: b.id, packageId: p.id } });
    const r = await startOnboarding({ name: "Ace Client", email: "ace@x.co", type: "ACE", packageId: p.id, aceSlot: { batchId: b.id, startOn: "2026-12-04" } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const c = await db.client.findFirstOrThrow({ where: { email: "ace@x.co" } });
    expect(c.aceSlotId).not.toBeNull();
    expect(await db.aceSlot.findUniqueOrThrow({ where: { id: c.aceSlotId! } })).toMatchObject({ clientId: c.id });
    const sent = JSON.stringify(ghl.send.mock.calls) + JSON.stringify(await db.notification.findMany());
    expect(sent).not.toMatch(/pay the onboarding fee/);
    expect(templates.onboardingInvite({ name: "A B", url: "u", ace: true }).html).toMatch(/prepaid through the ACE program/);
    expect(templates.onboardingInvite({ name: "A B", url: "u" }).html).toMatch(/pay the onboarding fee/);

    // No slot left: no client is created and nothing is sent.
    const before = await db.notification.count();
    const again = await startOnboarding({ name: "Second", email: "s@x.co", type: "ACE", packageId: p.id, aceSlot: { batchId: b.id, startOn: "2026-12-04" } });
    expect(again.ok).toBe(false);
    expect(await db.client.count({ where: { email: "s@x.co" } })).toBe(0);
    expect(await db.notification.count()).toBe(before);
  });

  it("only the Super Admin and Owners can place a client in an ACE slot; an Admin can still add the ACE client", async () => {
    const p = await db.package.create({ data: { name: "Essentials", monthlyPriceCents: 40000, onboardingFeeCents: 50000 } });
    as("ADMIN");
    const slot = await startOnboarding({ name: "X", email: "x@x.co", type: "ACE", packageId: p.id, aceSlot: { batchId: "b", startOn: "2026-12-04" } });
    expect(slot.ok).toBe(false);
    expect(await db.client.count({ where: { email: "x@x.co" } })).toBe(0);
    expect((await startOnboarding({ name: "X", email: "x@x.co", type: "ACE", packageId: p.id })).ok).toBe(true);
    expect((await startOnboarding({ name: "Y", email: "y@x.co", type: "DIRECT", aceSlot: { batchId: "b", startOn: "2026-12-04" } })).ok).toBe(false);
  });
});
