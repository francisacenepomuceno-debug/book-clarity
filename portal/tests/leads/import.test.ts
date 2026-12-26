import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { importLeads, leadsFromCsv, parseCsv } from "@/leads/import";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));

const mk = (id: string, role: string) => ({ user: { id, email: `${id}@bc.test`, name: id, role, totpEnabled: true }, twoFactorVerified: true });
let partnerId: string;

beforeEach(async () => {
  await resetDb();
  await db.user.create({ data: { id: "jose", email: "jose@bc.test", name: "Jose", role: "OWNER" } });
  await db.user.create({ data: { id: "view", email: "v@bc.test", name: "View", role: "VIEWER" } });
  sessionRef.current = mk("jose", "OWNER");
  partnerId = (await db.referralPartner.create({ data: { name: "Partner A", notifyOwner: false } })).id;
});

describe("CSV reading", () => {
  it("handles quotes, commas, line breaks inside quotes, BOM and Windows line ends", () => {
    expect(parseCsv('\uFEFFName,Notes\r\n"Doe, Jo","said ""hi""\nthen left"\r\nAl,x\r\n')).toEqual([["Name", "Notes"], ["Doe, Jo", 'said "hi"\nthen left'], ["Al", "x"]]);
  });
  it("matches the column names loosely and needs a Name column", () => {
    expect(leadsFromCsv("Name,Company,Phone ,Email,Notes\nA,B,555,a@b.test,n").rows[0]).toEqual({ name: "A", company: "B", phone: "555", email: "a@b.test", note: "n" });
    expect(leadsFromCsv("Company,Email\nB,a@b.test").error).toMatch(/Name column/);
    expect(leadsFromCsv("Name\n").error).toMatch(/no rows/);
  });
});

describe("importLeads", () => {
  const csv = [
    "Name,Company,Email,Phone,Notes",
    'Ann Test,Test Roofing,ann@testroofing.example,(305) 555-0101,"Met at the expo, wants job costing"',
    "Bob NoContact,No Contact LLC,,,",
    "Cy Two,Two Phones,cy@two.example,\"770-555-0102, cell 404-555-0103\",",
    "Ann Again,Test Roofing,ann@testroofing.example,,repeat",
    "Dee Bad,Bad Email Co,not-an-email,,",
  ].join("\n");

  it("adds each addressable row under the partner with its notes, and says why the others were skipped", async () => {
    const r = await importLeads(csv, partnerId);
    expect(r).toMatchObject({ ok: true, result: { added: 2, total: 5 } });
    const leads = await db.lead.findMany({ include: { events: true }, orderBy: { contactName: "asc" } });
    expect(leads.map((l) => l.contactName)).toEqual(["Ann Test", "Cy Two"]);
    expect(leads[0]).toMatchObject({ partnerId, source: "PARTNER", companyName: "Test Roofing", phone: "305-555-0101" });
    expect(leads[0].events.some((e) => e.kind === "NOTE" && e.text === "Met at the expo, wants job costing")).toBe(true);
    expect(leads[1].phone).toBe("770-555-0102");
    if (r.ok) expect(r.result.skipped.map((s) => s.who)).toEqual(["Bob NoContact", "Ann Again", "Dee Bad"]);
  });

  it("skips people who are already clients, and a second import adds nothing", async () => {
    await db.client.create({ data: { name: "Existing Client", email: "ann@testroofing.example" } });
    expect(await importLeads(csv, partnerId)).toMatchObject({ ok: true, result: { added: 1 } });
    expect(await importLeads(csv, partnerId)).toMatchObject({ ok: true, result: { added: 0 } });
    expect(await db.lead.count()).toBe(1);
  });

  it("needs permission and a real partner", async () => {
    expect(await importLeads(csv, "nope")).toMatchObject({ ok: false, error: expect.stringContaining("who these leads are from") });
    sessionRef.current = mk("view", "VIEWER");
    expect(await importLeads(csv, partnerId)).toMatchObject({ ok: false });
    expect(await db.lead.count()).toBe(0);
  });
});
