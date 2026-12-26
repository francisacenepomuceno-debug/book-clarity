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
    expect(leadsFromCsv("Name,Company,Phone ,Email,Notes\nA,B,555,a@b.test,n").rows[0]).toEqual({ name: "A", company: "B", phone: "555", email: "a@b.test", note: "n", referrer: "" });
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

describe("importLeads with a Referred by column", () => {
  const csv = [
    "Name,Company,Email,Phone,Notes,Referred by",
    "Pat One,One Co,pat@one.example,,n1,Newbie Referrer",
    "Pat Two,Two Co,pat@two.example,,n2,newbie referrer",
    "Pat Three,Three Co,pat@three.example,,n3,Partner A",
    "Pat Four,Four Co,pat@four.example,,n4,",
    "Pat Five,Five Co,pat@five.example,,n5,Ed Existing",
    "Pat Six,Six Co,pat@six.example,,n6,Ed Existingson",
  ].join("\n");

  it("credits partners, adds new referrers as affiliates at 10%, matches existing people, and won't add a near-duplicate name", async () => {
    await db.executive.create({ data: { name: "Ed Existing" } });
    const r = await importLeads(csv, null);
    expect(r).toMatchObject({ ok: true, result: { added: 5, affiliatesAdded: ["Newbie Referrer"] } });
    if (r.ok) expect(r.result.skipped.map((x) => x.who)).toEqual(["Pat Six"]);
    const aff = await db.executive.findFirstOrThrow({ where: { name: "Newbie Referrer" } });
    expect(aff.kind).toBe("AFFILIATE");
    expect(await db.executive.count({ where: { name: { contains: "newbie", mode: "insensitive" } } })).toBe(1);
    const one = await db.lead.findFirstOrThrow({ where: { contactName: "Pat One" } });
    expect(one).toMatchObject({ source: "MANUAL", partnerId: null, sourceTag: "Referred by: Newbie Referrer" });
    expect(JSON.stringify(one.commissionShares)).toContain(`"ratePercent":10`);
    expect(JSON.stringify(one.commissionShares)).toContain(aff.id);
    expect((await db.lead.findFirstOrThrow({ where: { contactName: "Pat Three" } })).partnerId).toBe(partnerId);
    expect((await db.lead.findFirstOrThrow({ where: { contactName: "Pat Four" } })).sourceTag).toBeNull();
    expect(JSON.stringify((await db.lead.findFirstOrThrow({ where: { contactName: "Pat Five" } })).commissionShares)).toContain((await db.executive.findFirstOrThrow({ where: { name: "Ed Existing" } })).id);
  });

  it("skips a name that only matches someone's first name, with a message, and creates no one", async () => {
    await db.executive.create({ data: { name: "Jose" } });
    const r = await importLeads("Name,Email,Referred by\nPat,pat@x.example,Jose Cortes", null);
    expect(r).toMatchObject({ ok: true, result: { added: 0 } });
    if (r.ok) expect(r.result.skipped[0].why).toContain("Jose");
    expect(await db.executive.count({ where: { name: "Jose Cortes" } })).toBe(0);
  });

  it("a chosen partner overrides the column", async () => {
    const r = await importLeads("Name,Email,Referred by\nPat,pat@x.example,Someone Else", partnerId);
    expect(r).toMatchObject({ ok: true, result: { added: 1, affiliatesAdded: [] } });
    expect(await db.executive.count({ where: { name: "Someone Else" } })).toBe(0);
  });
});

