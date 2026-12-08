import { describe, expect, it } from "vitest";
import { enrichSite } from "../../bot/lead-finder/enrich";

type Route = { status?: number; body?: string; type?: string; throws?: boolean };
function fakeFetch(routes: Record<string, Route>) {
  const calls: { url: string; ua?: string }[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, ua: (init?.headers as Record<string, string> | undefined)?.["User-Agent"] });
    const r = routes[new URL(url).pathname];
    if (!r) return new Response("", { status: 404 });
    if (r.throws) throw new Error("timeout");
    return new Response(r.body ?? "", { status: r.status ?? 200, headers: { "content-type": r.type ?? "text/html" } });
  }) as typeof fetch;
  return { fn, calls };
}

describe("enrichSite", () => {
  it("fetches nothing but robots.txt when robots disallows everything", async () => {
    const f = fakeFetch({ "/robots.txt": { body: "User-agent: *\nDisallow: /", type: "text/plain" }, "/": { body: "a@acme.com" } });
    expect(await enrichSite("https://acme.com", f.fn)).toEqual({});
    expect(f.calls.map((c) => new URL(c.url).pathname)).toEqual(["/robots.txt"]);
  });
  it("tries /, /contact, /about and stops at the first page with an email", async () => {
    const f = fakeFetch({ "/": { body: "<p>Hi</p>" }, "/contact": { body: "Owner: Jane Smith <a href='mailto:jane@acme.com'>x</a>" }, "/about": { body: "z@acme.com" } });
    expect(await enrichSite("https://acme.com", f.fn)).toEqual({ email: "jane@acme.com", contactName: "Jane Smith" });
    expect(f.calls.map((c) => new URL(c.url).pathname)).toEqual(["/robots.txt", "/", "/contact"]);
  });
  it("makes at most 3 page requests", async () => {
    const f = fakeFetch({ "/": { body: "" }, "/contact": { body: "" }, "/about": { body: "" } });
    await enrichSite("https://acme.com", f.fn);
    expect(f.calls.length).toBe(4);
  });
  it("returns {} for a 403, a timeout and a non-HTML response", async () => {
    expect(await enrichSite("https://acme.com", fakeFetch({ "/": { status: 403 }, "/contact": { status: 403 }, "/about": { status: 403 } }).fn)).toEqual({});
    expect(await enrichSite("https://acme.com", fakeFetch({ "/": { throws: true }, "/contact": { throws: true }, "/about": { throws: true } }).fn)).toEqual({});
    expect(await enrichSite("https://acme.com", fakeFetch({ "/": { body: "a@acme.com", type: "application/pdf" } }).fn)).toEqual({});
  });
  it("sends the bot User-Agent", async () => {
    const f = fakeFetch({ "/": { body: "" } });
    await enrichSite("https://acme.com", f.fn);
    expect(f.calls.every((c) => c.ua === "BookClarityLeadFinder/1.0")).toBe(true);
  });
  it("keeps reading pages when only an off-domain email is found, and prefers a same-domain one later", async () => {
    const f = fakeFetch({ "/": { body: "acmeroofing@gmail.com" }, "/contact": { body: "owner@acmeroofing.com" } });
    expect(await enrichSite("https://acmeroofing.com", f.fn)).toEqual({ email: "owner@acmeroofing.com" });
  });
  it("falls back to the off-domain email when no page has a same-domain one", async () => {
    const f = fakeFetch({ "/": { body: "acmeroofing@gmail.com" } });
    expect(await enrichSite("https://acmeroofing.com", f.fn)).toEqual({ email: "acmeroofing@gmail.com" });
  });
});
