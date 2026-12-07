import { describe, expect, it } from "vitest";
import { cleanEmail, cleanWebsite, defaultShares, formatPhone, inTargetState, isNotNow, normalizeState, parseBotCommission, phoneKey, revenueToCents, validShares } from "@/leads/domain";
import { weeklyUpdateText } from "@/leads/weekly";

describe("targeting: state and revenue", () => {
  it("normalizes states and only targets FL and GA", () => {
    expect(normalizeState("fl")).toBe("FL");
    expect(normalizeState(" Florida ")).toBe("FL");
    expect(normalizeState("Georgia")).toBe("GA");
    expect(normalizeState("tx")).toBe("TX");
    expect(normalizeState("")).toBeNull();
    expect(normalizeState(null)).toBeNull();
    expect(inTargetState("GA")).toBe(true);
    expect(inTargetState("TX")).toBe(false);
    expect(inTargetState(null)).toBe(false);
  });
  it("turns revenue into cents", () => {
    expect(revenueToCents(250000)).toBe(25_000_000);
    expect(revenueToCents("$250,000")).toBe(25_000_000);
    expect(revenueToCents("lots")).toBeNull();
    expect(revenueToCents(null)).toBeNull();
  });
});

describe("phone, email and website cleanup", () => {
  it("turns any US number into 10 digits", () => {
    expect(phoneKey("(305) 555-0142")).toBe("3055550142");
    expect(phoneKey("+1 305.555.0142")).toBe("3055550142");
    expect(phoneKey("1-305-555-0142")).toBe("3055550142");
    expect(formatPhone("3055550142")).toBe("(305) 555-0142");
  });
  it("rejects numbers that can't be US mobiles", () => {
    for (const bad of ["555-0142", "0055550142", "1155550142", "+44 20 7946 0958", "", null, "abc"]) expect(phoneKey(bad as string | null), String(bad)).toBeNull();
  });
  it("checks emails", () => {
    expect(cleanEmail("  Maria@ValleRoofing.com ")).toBe("maria@valleroofing.com");
    expect(cleanEmail("maria@")).toBeNull();
    expect(cleanEmail("no spaces@x.com")).toBeNull();
  });
  it("makes websites https and drops junk", () => {
    expect(cleanWebsite("valleroofing.com")).toBe("https://valleroofing.com");
    expect(cleanWebsite("http://valleroofing.com/")).toBe("http://valleroofing.com");
    expect(cleanWebsite("not a site")).toBeNull();
    expect(cleanWebsite("")).toBeNull();
  });
});

describe("commission defaults", () => {
  it("gives a partner's executive all 10%, the owner 10% otherwise, and bot leads the chosen split", () => {
    const base = { ownerExecutiveId: "jose", referrerExecutiveId: null as string | null };
    expect(defaultShares({ ...base, source: "MANUAL" })).toEqual([{ executiveId: "jose", ratePercent: 10 }]);
    expect(defaultShares({ ...base, source: "PARTNER", referrerExecutiveId: "albert" })).toEqual([{ executiveId: "albert", ratePercent: 10 }]);
    expect(defaultShares({ ...base, source: "PARTNER" })).toEqual([{ executiveId: "jose", ratePercent: 10 }]);
    expect(defaultShares({ ...base, source: "BOT" })).toEqual([{ executiveId: "jose", ratePercent: 10 }]);
    expect(defaultShares({ ...base, source: "BOT", botCommission: "exec:albert" })).toEqual([{ executiveId: "albert", ratePercent: 10 }]);
    expect(defaultShares({ ...base, source: "BOT", botCommission: "split:jose,albert" })).toEqual([{ executiveId: "jose", ratePercent: 5 }, { executiveId: "albert", ratePercent: 5 }]);
    expect(defaultShares({ ...base, source: "BOT", botCommission: "junk" })).toEqual([{ executiveId: "jose", ratePercent: 10 }]);
    expect(defaultShares({ ownerExecutiveId: null, referrerExecutiveId: null, source: "MANUAL" })).toEqual([]);
    expect(parseBotCommission("split:a,b,a")).toEqual(["a", "b"]);
  });
  it("validates a split", () => {
    expect(validShares([{ executiveId: "a", ratePercent: 5 }, { executiveId: "b", ratePercent: 5 }])).toBeNull();
    expect(validShares([{ executiveId: "a", ratePercent: 5 }, { executiveId: "a", ratePercent: 5 }])).toMatch(/only once/);
    expect(validShares([{ executiveId: "a", ratePercent: 0 }])).toMatch(/more than 0/);
    expect(validShares([{ executiveId: "a", ratePercent: 20 }, { executiveId: "b", ratePercent: 20 }])).toMatch(/more than 30/);
  });
  it("recognises 'not now'", () => {
    expect(isNotNow("Not now")).toBe(true);
    expect(isNotNow("not now, maybe spring")).toBe(true);
    expect(isNotNow("Went with someone else")).toBe(false);
  });
});

describe("weekly update", () => {
  it("lists every section in the WhatsApp order, with None for empty ones", () => {
    const text = weeklyUpdateText({ onboarded: [{ name: "ideal siding", on: new Date("2026-12-03T12:00:00Z") }], committed: [], active: [{ name: "Valle Roofing", stage: "proposal sent", note: "wants a discount" }], pending: [{ name: "Maria (Acme)" }], partners: [{ name: "Albert", leads: 1 }], older: [{ name: "Old Co", why: "lost (Not now)" }] }, new Date("2026-12-08T12:00:00Z"));
    const order = ["Recently onboarded", "Recently committed", "Current pipeline: active", "Pending introductions", "Networking / referral relationships", "Older pipeline"].map((t) => text.indexOf(`*${t}*`));
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).toContain("• ideal siding");
    expect(text).toContain("• Valle Roofing: proposal sent - wants a discount");
    expect(text).toContain("*Recently committed*\n• None");
    expect(text).toContain("• Albert (1 lead)");
  });
});
