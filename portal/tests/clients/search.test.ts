import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { searchClients } from "@/clients/search";
import { GET } from "@/app/api/clients/suggest/route";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));

beforeEach(async () => {
  await resetDb();
  sessionRef.current = { user: { id: "u", email: "u@x.co", name: "U", role: "ADMIN", totpEnabled: true }, twoFactorVerified: true };
  await db.client.create({ data: { name: "Jane Doe", companyName: "Acme Bakery LLC", email: "jane@acme.co" } });
  await db.client.create({ data: { name: "Jane Roe", companyName: "Roe Plumbing", email: "jane@roe.co" } });
  await db.client.create({ data: { name: "Sam Sample", email: "sam@sample.co", stripeSubscriptionId: "sub_abc123" } });
});

describe("client search", () => {
  it("matches company, contact, email or a Stripe ID, and every word has to match", async () => {
    expect((await searchClients("acme")).map((c) => c.name)).toEqual(["Jane Doe"]);
    expect((await searchClients("JANE")).map((c) => c.companyName)).toEqual(["Acme Bakery LLC", "Roe Plumbing"]);
    expect((await searchClients("jane roe")).map((c) => c.name)).toEqual(["Jane Roe"]);
    expect((await searchClients("sample.co")).map((c) => c.name)).toEqual(["Sam Sample"]);
    expect((await searchClients("sub_abc123")).map((c) => c.name)).toEqual(["Sam Sample"]);
    expect(await searchClients("nobody")).toEqual([]);
    expect(await searchClients("   ")).toEqual([]);
  });

  it("suggests a few clients as you type, and nothing for a signed-out visitor", async () => {
    const get = async (q: string) => GET(new Request(`http://x/api/clients/suggest?q=${q}`));
    const ok = await get("jane");
    const j = (await ok.json()) as { results: { title: string; href: string }[] };
    expect(j.results.map((r) => r.title)).toEqual(["Acme Bakery LLC", "Roe Plumbing"]);
    expect(((await (await get("j")).json()) as { results: unknown[] }).results).toEqual([]); // too short
    sessionRef.current = null;
    const out = await get("jane");
    expect(out.status).toBe(401);
    expect(((await out.json()) as { results: unknown[] }).results).toEqual([]);
  });
});
