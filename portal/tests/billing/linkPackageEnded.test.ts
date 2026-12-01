import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { linkClientPackage } from "@/billing/pricing";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));

beforeEach(async () => {
  await resetDb();
  sessionRef.current = { user: { id: "o", email: "o@x.co", name: "O", role: "OWNER", totpEnabled: true }, twoFactorVerified: true };
  await db.user.create({ data: { id: "o", email: "o@x.co", name: "O", role: "OWNER" } });
});

describe("linking a package for an ended client", () => {
  it("works for an ended client whose only subscription was cancelled, and for one with no subscription at all", async () => {
    const ent = await db.package.create({ data: { name: "Enterprise", monthlyPriceCents: 95000, onboardingFeeCents: 0 } });
    const ended = await db.client.create({ data: { name: "Duct Doctor", stripeCustomerId: "cus_d", stripeSubscriptionId: "sub_old", endedAt: new Date("2026-10-29") } });
    expect(await linkClientPackage(ended.id, ent.id, "sub_old")).toEqual({ ok: true });
    expect((await db.client.findUniqueOrThrow({ where: { id: ended.id } })).packageId).toBe(ent.id);
    expect((await db.clientSubscription.findUniqueOrThrow({ where: { stripeSubscriptionId: "sub_old" } })).packageId).toBe(ent.id);

    const bare = await db.client.create({ data: { name: "No Sub" } });
    expect(await linkClientPackage(bare.id, ent.id, undefined)).toEqual({ ok: true });
    expect((await db.client.findUniqueOrThrow({ where: { id: bare.id } })).packageId).toBe(ent.id);
  });
});
