import { describe, expect, it } from "vitest";
import { sendLeads } from "../../bot/lead-finder/send";
import type { IntakeLead } from "../../bot/lead-finder/types";

const lead = (i: number): IntakeLead => ({ externalId: `places:${i}`, companyName: "Co", email: "a@b.com", phone: "9045550100", state: "FL", trade: "roofing", sourceTag: "lead-finder:roofing-fl" });
const leads = (n: number) => Array.from({ length: n }, (_, i) => lead(i));
const opts = { portalUrl: "https://portal.test", token: "SECRET-TOKEN" };

function fakePortal(respond?: (n: number, body: { leads: IntakeLead[] }) => Response) {
  const calls: { url: string; auth: string; body: { leads: IntakeLead[] } }[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push({ url, auth: (init?.headers as Record<string, string>).Authorization, body });
    if (respond) return respond(calls.length, body);
    const results = body.leads.map(() => ({ status: "created" }));
    return new Response(JSON.stringify({ created: body.leads.length, duplicates: 0, rejected: 0, results }));
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe("sendLeads", () => {
  it("splits 250 leads into batches of 100, 100 and 50 and sums the counts", async () => {
    const f = fakePortal();
    const r = await sendLeads(leads(250), opts, f.fn);
    expect(f.calls.map((c) => c.body.leads.length)).toEqual([100, 100, 50]);
    expect(f.calls[0].url).toBe("https://portal.test/api/leads/intake");
    expect(f.calls[0].auth).toBe("Bearer SECRET-TOKEN");
    expect(r).toMatchObject({ created: 250, duplicates: 0, rejected: 0 });
  });
  it("tallies rejection reasons", async () => {
    const f = fakePortal(() => new Response(JSON.stringify({ created: 1, duplicates: 1, rejected: 2, results: [{ status: "created" }, { status: "duplicate" }, { status: "rejected", reason: "Only FL and GA" }, { status: "rejected", reason: "Only FL and GA" }] })));
    const r = await sendLeads(leads(4), opts, f.fn);
    expect(r).toEqual({ created: 1, duplicates: 1, rejected: 2, reasons: { "Only FL and GA": 2 } });
  });
  it("stops on a 401 and sends no further batches", async () => {
    const f = fakePortal(() => new Response("no", { status: 401 }));
    await expect(sendLeads(leads(250), opts, f.fn)).rejects.toThrow("Portal rejected the token (401)");
    expect(f.calls.length).toBe(1);
  });
  it("throws on a 500 without leaking the token", async () => {
    const f = fakePortal(() => new Response("boom SECRET-TOKEN", { status: 500 }));
    const err = await sendLeads(leads(1), opts, f.fn).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/500/);
    expect((err as Error).message).not.toContain("SECRET-TOKEN");
  });
  it("sends nothing for an empty list", async () => {
    const f = fakePortal();
    expect(await sendLeads([], opts, f.fn)).toEqual({ created: 0, duplicates: 0, rejected: 0, reasons: {} });
    expect(f.calls.length).toBe(0);
  });

  describe("maxCreated", () => {
    it("sends only as many as are still wanted and stops once that many are created", async () => {
      const f = fakePortal();
      const r = await sendLeads(leads(25), { ...opts, maxCreated: 10 }, f.fn);
      expect(f.calls.map((c) => c.body.leads.length)).toEqual([10]);
      expect(r).toMatchObject({ created: 10, unsent: 15 });
    });
    it("lets duplicates and rejects not count, and keeps going until enough are created", async () => {
      const f = fakePortal((n, body) => {
        const results = body.leads.map((_, i) => (n === 1 && i < 4 ? { status: "duplicate" } : { status: "created" }));
        return new Response(JSON.stringify({ created: results.filter((x) => x.status === "created").length, duplicates: results.filter((x) => x.status === "duplicate").length, rejected: 0, results }));
      });
      const r = await sendLeads(leads(25), { ...opts, maxCreated: 10 }, f.fn);
      expect(f.calls.map((c) => c.body.leads.length)).toEqual([10, 4]);
      expect(r).toMatchObject({ created: 10, duplicates: 4, unsent: 11 });
    });
    it("has no unsent count when everything was sent", async () => {
      const r = await sendLeads(leads(5), { ...opts, maxCreated: 10 }, fakePortal().fn);
      expect(r.unsent).toBeUndefined();
    });
  });
});
