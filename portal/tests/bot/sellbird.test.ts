import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fillPhones, parseCsv, rowsToProspects } from "../../bot/lead-finder/sellbird";

const csv = readFileSync(new URL("./fixtures/sellbird-export.csv", import.meta.url), "utf8");
const opts = { trade: "roofing", state: "FL" as const };

describe("parseCsv", () => {
  it("strips a BOM and handles quoted commas, embedded newlines and doubled quotes", () => {
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(3);
    expect(rows[0].email).toBe("jane@acmeroofing.com");
    expect(rows[0].company_name).toBe("Acme Roofing, LLC");
    expect(rows[0].personalization).toBe("Line one\nline two");
    expect(rows[2].company_name).toBe('Quote "Co"');
  });
});

describe("rowsToProspects", () => {
  it("maps Sellbird columns and keeps only verified emails", () => {
    const p = rowsToProspects(parseCsv(csv), opts);
    expect(p).toHaveLength(2);
    expect(p[0]).toEqual({ externalId: "sellbird:acmeroofing.com", companyName: "Acme Roofing, LLC", contactName: "Jane Smith", email: "jane@acmeroofing.com", website: "https://www.acmeroofing.com", phone: undefined, state: "FL", trade: "roofing" });
  });
  it("uses a phone column when the CSV has one, and ids a row with no website by its email", () => {
    const p = rowsToProspects([{ email: "x@y.com", company_name: "Y", phone: "(904) 555-0100", email_status: "verified" }], opts);
    expect(p[0].phone).toBe("(904) 555-0100");
    expect(p[0].externalId).toBe("sellbird:x@y.com");
  });
  it("ignores unknown columns", () => {
    expect(rowsToProspects([{ email: "x@y.com", company_name: "Y", email_status: "verified", mystery: "z" }], opts)).toHaveLength(1);
  });
});

describe("fillPhones", () => {
  const places = (list: object[], status = 200) => (async () => new Response(JSON.stringify({ places: list }), { status })) as unknown as typeof fetch;
  const prospect = { externalId: "sellbird:acmeroofing.com", companyName: "Acme Roofing", email: "j@acmeroofing.com", website: "https://www.acmeroofing.com", state: "FL", trade: "roofing" };
  it("adds a phone only when the Places result has the same website host", async () => {
    const hit = await fillPhones([prospect], "KEY", places([{ websiteUri: "https://acmeroofing.com/", nationalPhoneNumber: "(904) 555-0100" }]));
    expect(hit[0].phone).toBe("(904) 555-0100");
    const miss = await fillPhones([prospect], "KEY", places([{ websiteUri: "https://other.com", nationalPhoneNumber: "(904) 555-0199" }]));
    expect(miss[0].phone).toBeUndefined();
  });
  it("leaves a prospect that already has a phone alone and survives a failed lookup", async () => {
    const calls: number[] = [];
    const counting = (async () => { calls.push(1); return new Response("x", { status: 500 }); }) as unknown as typeof fetch;
    const out = await fillPhones([{ ...prospect, phone: "9045550100" }, prospect], "KEY", counting);
    expect(out[0].phone).toBe("9045550100");
    expect(out[1].phone).toBeUndefined();
    expect(calls.length).toBe(1);
  });
});
