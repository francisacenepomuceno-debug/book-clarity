import { describe, expect, it } from "vitest";
import { DEFAULT_CITIES, discover } from "../../bot/lead-finder/places";

const place = (id: string, name = "Acme", extra: object = {}) => ({ id, displayName: { text: name }, nationalPhoneNumber: "(904) 555-0100", websiteUri: "https://acme.com", ...extra });

function fakePlaces(pages: Record<string, { places: object[]; nextPageToken?: string }[]>, status = 200) {
  const calls: { body: any; key?: string }[] = [];
  const idx: Record<string, number> = {};
  const fn = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push({ body, key: (init?.headers as Record<string, string>)["X-Goog-Api-Key"] });
    if (status !== 200) return new Response("denied", { status });
    const q = body.textQuery as string;
    const list = pages[q] ?? [{ places: [] }];
    const i = body.pageToken ? Number(body.pageToken) : 0;
    idx[q] = i;
    return new Response(JSON.stringify(list[i]), { status: 200 });
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const opts = { trade: "roofing", state: "FL" as const, cities: ["Jacksonville"], limit: 50, apiKey: "SECRET-KEY" };

describe("discover", () => {
  it("maps a place to a Prospect", async () => {
    const f = fakePlaces({ "roofing in Jacksonville, FL": [{ places: [place("p1", "Acme Roofing")] }] });
    expect(await discover(opts, f.fn)).toEqual([{ externalId: "places:p1", companyName: "Acme Roofing", phone: "(904) 555-0100", website: "https://acme.com", state: "FL", trade: "roofing" }]);
    expect(f.calls[0].key).toBe("SECRET-KEY");
  });
  it("follows nextPageToken until the limit is reached, then stops", async () => {
    const f = fakePlaces({ "roofing in Jacksonville, FL": [{ places: [place("a"), place("b")], nextPageToken: "1" }, { places: [place("c"), place("d")], nextPageToken: "2" }, { places: [place("e")] }] });
    const r = await discover({ ...opts, limit: 3 }, f.fn);
    expect(r.map((p) => p.externalId)).toEqual(["places:a", "places:b", "places:c"]);
    expect(f.calls.length).toBe(2);
  });
  it("returns a place once when two cities both list it", async () => {
    const f = fakePlaces({ "roofing in Jacksonville, FL": [{ places: [place("x")] }], "roofing in Tampa, FL": [{ places: [place("x"), place("y")] }] });
    const r = await discover({ ...opts, cities: ["Jacksonville", "Tampa"] }, f.fn);
    expect(r.map((p) => p.externalId)).toEqual(["places:x", "places:y"]);
  });
  it("throws on a non-200 without leaking the API key", async () => {
    const f = fakePlaces({}, 403);
    await expect(discover(opts, f.fn)).rejects.toThrow(/403/);
    await expect(discover(opts, f.fn)).rejects.not.toThrow(/SECRET-KEY/);
  });
  it("has default cities for both states", () => {
    expect(DEFAULT_CITIES.FL.length).toBeGreaterThanOrEqual(8);
    expect(DEFAULT_CITIES.GA.length).toBeGreaterThanOrEqual(8);
  });
});
