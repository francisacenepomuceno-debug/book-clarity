import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { listPackages } from "@/packages/packages";
import { packageCardStats } from "@/packages/stats";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));

beforeEach(async () => {
  await resetDb();
  sessionRef.current = { user: { id: "u", email: "u@x.co", name: "U", role: "OWNER", totpEnabled: true }, twoFactorVerified: true };
});

describe("package card stats", () => {
  it("counts active clients per package, revenue at list price, share, and the two badges", async () => {
    const ess = await db.package.create({ data: { name: "Essentials", monthlyPriceCents: 35000, onboardingFeeCents: 35000 } });
    const gro = await db.package.create({ data: { name: "Growth", monthlyPriceCents: 65000, onboardingFeeCents: 65000 } });
    const cus = await db.package.create({ data: { name: "Custom", monthlyPriceCents: 0, onboardingFeeCents: 0, isCustom: true } });
    const mk = (n: string, packageId: string, type: "DIRECT" | "ACE" = "DIRECT", extra: object = {}) => db.client.create({ data: { name: n, packageId, type, ...extra } });
    await mk("a", ess.id); await mk("b", ess.id); await mk("c", ess.id, "ACE"); await mk("d", gro.id); await mk("e", cus.id);
    await mk("gone", gro.id, "DIRECT", { endedAt: new Date() });
    const s = await packageCardStats(await listPackages());
    expect(s.get(ess.id)).toMatchObject({ clients: 3, direct: 2, ace: 1, revenueCents: 70000, sharePct: 60 });
    expect(s.get(gro.id)).toMatchObject({ clients: 1, direct: 1, revenueCents: 65000, sharePct: 20 });
    expect(s.get(cus.id)).toMatchObject({ clients: 1, revenueCents: null });
    expect(s.get(ess.id)!.badges).toEqual(["popular", "best"]);
    expect(s.get(gro.id)!.badges).toEqual([]);
  });

  it("counts a client whose Custom package is a second subscription, once per package", async () => {
    const ess = await db.package.create({ data: { name: "Essentials", monthlyPriceCents: 35000, onboardingFeeCents: 35000 } });
    const apar = await db.package.create({ data: { name: "Enterprise Custom - AP/AR", monthlyPriceCents: 0, onboardingFeeCents: 150000, isCustom: true } });
    const a = await db.client.create({ data: { name: "a", packageId: ess.id, stripeSubscriptionId: "sub_a1" } });
    const b = await db.client.create({ data: { name: "b", packageId: ess.id, stripeSubscriptionId: "sub_b1" } });
    await db.clientSubscription.create({ data: { clientId: a.id, stripeSubscriptionId: "sub_a2", packageId: apar.id } });
    await db.clientSubscription.create({ data: { clientId: a.id, stripeSubscriptionId: "sub_a1", packageId: ess.id } }); // its own main row: still one client
    await db.clientSubscription.create({ data: { clientId: b.id, stripeSubscriptionId: "sub_b2", packageId: apar.id, endedAt: new Date() } }); // cancelled: not counted
    const s = await packageCardStats(await listPackages());
    expect(s.get(apar.id)).toMatchObject({ clients: 1, direct: 1, revenueCents: null, sharePct: 50 });
    expect(s.get(apar.id)!.people).toEqual([{ name: "a", href: "/clients/sub_a2" }]);
    expect(s.get(ess.id)!.people).toEqual([{ name: "a", href: "/clients/sub_a1" }, { name: "b", href: "/clients/sub_b1" }]);
    expect(s.get(ess.id)).toMatchObject({ clients: 2, revenueCents: 70000, sharePct: 100 });
  });
});
