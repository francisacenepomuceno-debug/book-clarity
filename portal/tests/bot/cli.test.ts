import { describe, expect, it } from "vitest";
import { citiesFor, parseArgs, pickRotation, run, TRADES } from "../../bot/lead-finder/cli";

describe("parseArgs", () => {
  it("defaults to discover, limit 50, no dry run", () => {
    expect(parseArgs(["--trade", "roofing", "--state", "FL"])).toEqual({ mode: "discover", trade: "roofing", state: "FL", limit: 50, dryRun: false, maxNew: 10 });
  });
  it("parses import-sellbird", () => {
    expect(parseArgs(["import-sellbird", "--file", "x.csv", "--trade", "roofing", "--state", "GA", "--dry-run"])).toMatchObject({ mode: "import-sellbird", file: "x.csv", state: "GA", dryRun: true });
  });
  it("rejects a state other than FL or GA", () => {
    expect(() => parseArgs(["--trade", "roofing", "--state", "TX"])).toThrow(/FL or GA/);
  });
  it("--rotate uses the day's pair", () => {
    const day = new Date("2026-12-08T11:17:00Z");
    expect(parseArgs(["--rotate"], day)).toMatchObject(pickRotation(day));
  });
});

describe("pickRotation", () => {
  it("changes every day and covers all 16 trade/state pairs", () => {
    const seen = new Set<string>();
    let prev = "";
    for (let d = 0; d < 16; d++) {
      const p = pickRotation(new Date(Date.UTC(2026, 0, 1 + d)));
      const k = `${p.trade}|${p.state}`;
      expect(k).not.toBe(prev);
      prev = k;
      seen.add(k);
    }
    expect(seen.size).toBe(TRADES.length * 2);
  });
});

describe("citiesFor", () => {
  it("starts from a different city each 16-day cycle so repeats go deeper, and keeps every city", () => {
    const day = (n: number) => new Date((16 * 1280 + n) * 86_400_000);
    const a = citiesFor("FL", day(0));
    const b = citiesFor("FL", day(16));
    expect(a[0]).not.toBe(b[0]);
    expect([...a].sort()).toEqual([...b].sort());
    expect(citiesFor("FL", day(0))[0]).toBe(citiesFor("FL", day(15))[0]);
  });
});

function world(opts: { intakeStatus?: number } = {}) {
  const calls: string[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("places.googleapis.com")) {
      return new Response(JSON.stringify({ places: [
        { id: "1", displayName: { text: "Acme Roofing" }, nationalPhoneNumber: "(904) 555-0100", websiteUri: "https://acme.test" },
        { id: "2", displayName: { text: "No Site Roofing" }, nationalPhoneNumber: "(904) 555-0101" },
      ] }));
    }
    if (url.startsWith("https://acme.test")) {
      return new Response(url.endsWith("robots.txt") ? "" : "Owner: Jane Smith jane@acme.test", { headers: { "content-type": url.endsWith("robots.txt") ? "text/plain" : "text/html" } });
    }
    if (url.endsWith("/api/leads/intake")) {
      const body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ created: body.leads.length, duplicates: 0, rejected: 0, results: body.leads.map(() => ({ status: "created" })) }), { status: opts.intakeStatus ?? 200 });
    }
    return new Response("", { status: 404 });
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const env = { GOOGLE_PLACES_API_KEY: "KEY-123", PORTAL_URL: "https://portal.test", LEADS_INTAKE_TOKEN: "TOK-456" };
const args = ["--trade", "roofing", "--state", "FL", "--limit", "5"];

describe("run", () => {
  it("--dry-run sends nothing to the intake and prints what it would send", async () => {
    const w = world(); const out: string[] = [];
    const code = await run([...args, "--dry-run"], env, { fetchFn: w.fn, log: (m) => out.push(m) });
    expect(code).toBe(0);
    expect(w.calls.some((u) => u.endsWith("/api/leads/intake"))).toBe(false);
    expect(out.join("\n")).toMatch(/would send 1/i);
  });
  it("sends enriched leads, tags the source and prints drop reasons", async () => {
    const w = world(); const out: string[] = [];
    const code = await run(args, env, { fetchFn: w.fn, log: (m) => out.push(m) });
    expect(code).toBe(0);
    const intake = w.calls.filter((u) => u.endsWith("/api/leads/intake"));
    expect(intake).toHaveLength(1);
    expect(out.join("\n")).toMatch(/no email: 1/);
    expect(out.join("\n")).toMatch(/created 1/);
  });
  it("stops at 10 new leads by default, and --max-new changes the cap", async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i), displayName: { text: `Co ${i}` }, nationalPhoneNumber: "(904) 555-0100", websiteUri: `https://co${i}.test` }));
    const calls: number[] = [];
    const fn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("places.googleapis.com")) return new Response(JSON.stringify({ places: many(30) }));
      if (url.endsWith("/api/leads/intake")) { const b = JSON.parse(String(init?.body)); calls.push(b.leads.length); return new Response(JSON.stringify({ created: b.leads.length, duplicates: 0, rejected: 0, results: b.leads.map(() => ({ status: "created" })) })); }
      return new Response(url.endsWith("robots.txt") ? "" : "hello@" + new URL(url).hostname, { headers: { "content-type": url.endsWith("robots.txt") ? "text/plain" : "text/html" } });
    }) as unknown as typeof fetch;
    const out: string[] = [];
    await run(["--trade", "roofing", "--state", "FL", "--limit", "30"], env, { fetchFn: fn, log: (m) => out.push(m) });
    expect(calls).toEqual([10]);
    expect(out.join("\n")).toMatch(/limit of 10 new leads/i);
    calls.length = 0;
    await run(["--trade", "roofing", "--state", "FL", "--limit", "30", "--max-new", "4"], env, { fetchFn: fn, log: () => {} });
    expect(calls).toEqual([4]);
  });
  it("names a missing env var without printing any secret value", async () => {
    const out: string[] = [];
    const code = await run(args, { GOOGLE_PLACES_API_KEY: "KEY-123", PORTAL_URL: "https://portal.test" }, { fetchFn: world().fn, log: (m) => out.push(m) });
    expect(code).toBe(1);
    expect(out.join("\n")).toContain("LEADS_INTAKE_TOKEN");
    expect(out.join("\n")).not.toContain("KEY-123");
  });
  it("exits 1 with a clear message when the portal is down", async () => {
    const out: string[] = [];
    const code = await run(args, env, { fetchFn: world({ intakeStatus: 500 }).fn, log: (m) => out.push(m) });
    expect(code).toBe(1);
    expect(out.join("\n")).toMatch(/500/);
    expect(out.join("\n")).not.toContain("TOK-456");
  });
});
