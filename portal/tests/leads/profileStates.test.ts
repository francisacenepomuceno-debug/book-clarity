import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { buildProfile } from "@/leads/profile";
import { resetDb } from "../helpers/db";

const session = { user: { id: "u1", email: "u1@bc.test", name: "Super", role: "SUPER_ADMIN", totpEnabled: true }, twoFactorVerified: true };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => session }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));

describe("buildProfile states", () => {
  beforeEach(async () => {
    await resetDb();
    await db.user.create({ data: { id: "u1", email: "u1@bc.test", name: "Super", role: "SUPER_ADMIN" } });
  });

  it("counts FL and GA, spelled any way, and groups every other state as Other", async () => {
    for (const [name, billingState] of [["a", "FL"], ["b", "fl"], ["c", "Florida"], ["d", "GA"], ["e", "TX"], ["f", "DAVAO DEL SUR"], ["g", null]] as const) {
      await db.client.create({ data: { name, billingState, status: "CURRENT" } });
    }
    const p = await buildProfile();
    expect(p.byState).toEqual([{ state: "FL", count: 3 }, { state: "GA", count: 1 }, { state: "Other", count: 2 }]);
  });

  it("shows no states when no client has one", async () => {
    await db.client.create({ data: { name: "x", status: "CURRENT" } });
    expect((await buildProfile()).byState).toEqual([]);
  });
});
