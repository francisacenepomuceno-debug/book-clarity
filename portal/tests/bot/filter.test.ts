import { describe, expect, it } from "vitest";
import { toIntakeLead } from "../../bot/lead-finder/filter";
import type { Prospect } from "../../bot/lead-finder/types";

const base: Prospect = { externalId: "places:abc", companyName: "Acme Roofing", email: "Owner@AcmeRoofing.com", phone: "+1 (904) 555-0100", state: "FL", trade: "roofing" };

describe("toIntakeLead", () => {
  it("drops a prospect with no email", () => {
    expect(toIntakeLead({ ...base, email: undefined }, "t")).toEqual({ drop: "no email" });
  });
  it("drops a prospect with a missing or short phone", () => {
    expect(toIntakeLead({ ...base, phone: undefined }, "t")).toEqual({ drop: "no phone" });
    expect(toIntakeLead({ ...base, phone: "555-0100" }, "t")).toEqual({ drop: "no phone" });
  });
  it("keeps a prospect with no website", () => {
    const r = toIntakeLead(base, "t");
    expect("lead" in r && r.lead.website).toBeUndefined();
  });
  it("normalises phone, lowercases email and passes sourceTag through", () => {
    const r = toIntakeLead({ ...base, website: "https://acmeroofing.com" }, "lead-finder:roofing-fl");
    expect(r).toMatchObject({ lead: { phone: "9045550100", email: "owner@acmeroofing.com", sourceTag: "lead-finder:roofing-fl", state: "FL", trade: "roofing" } });
  });
  it("falls back to the company name for contactName", () => {
    const r = toIntakeLead(base, "t");
    expect("lead" in r && r.lead.contactName).toBe("Acme Roofing");
  });
});
