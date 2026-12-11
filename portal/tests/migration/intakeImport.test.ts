import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { applyIntakeImport, bizKey, INTAKE_FIELDS, planIntakeImport } from "@/migration/intakeImport";
import { DEFAULT_INTAKE_QUESTIONS, parseIntakeQuestions } from "@/domain/intake";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const mk = (id: string, role: string) => ({ user: { id, email: `${id}@bc.test`, name: id, role, totpEnabled: true }, twoFactorVerified: true });

// Same two header rows as the real sheet (a merged group row, then the question row), with invented clients.
const HEAD = [
  "Client Information,,,Contact Person,,,,Business Details,,,Payor Details,",
  'Business Name:,Address,Website,Full Name,Phone,Email,Service Requested,Industry,Do you need assistance with accounting software set up or tra...,Number of 1099,Custom Reports (please specify),Specify Report Needed,Payor Name,Payor Email',
].join("\n");

beforeEach(async () => {
  await resetDb();
  sessionRef.current = mk("owner1", "OWNER");
  await db.user.create({ data: { id: "owner1", email: "owner1@bc.test", name: "owner1", role: "OWNER" } });
  // Two companies share one Stripe customer and email.
  await db.client.create({ data: { name: "Pat Roe", companyName: "Acme Roofing LLC", email: "pat@acme.test", status: "CURRENT" } });
  await db.client.create({ data: { name: "Pat Roe", companyName: "Acme Gutters LLC", email: "pat@acme.test", status: "CURRENT" } });
  await db.client.create({ data: { name: "Sam Lee", companyName: "Duct Co", email: "sam@duct.test", status: "CURRENT" } });
  await db.client.create({ data: { name: "Kim Fox", email: "kim@fox.test", status: "CURRENT", onboarding: { create: { intake: [{ question: "Industry", answer: "Law" }], intakeAt: new Date() } } } });
});

describe("intake import", () => {
  it("imports for a client whose intake step was marked done by hand with no answers", async () => {
    await db.client.create({ data: { name: "Lee Park", companyName: "Park Tires", email: "lee@park.test", status: "ONBOARDING", onboarding: { create: { intake: [], intakeAt: new Date() } } } });
    const csv = [HEAD, 'Park Tires,1 Elm,,Lee Park,555,lee@park.test,Growth,Tires,yes,0,,,,'].join("\n");
    const plan = await planIntakeImport(csv);
    expect(plan.skipped).toEqual([]);
    expect(plan.ready.map((r) => r.clientName)).toEqual(["Park Tires"]);
  });

  it("every sheet column is filed under one of the portal's own questions", () => {
    const labels = new Set(parseIntakeQuestions(DEFAULT_INTAKE_QUESTIONS).map((q) => q.label));
    const extra = INTAKE_FIELDS.filter((f) => !labels.has(f.label)).map((f) => f.label);
    expect(extra).toEqual(["Which type of loans or lines of credit?"]);
  });

  it("matches by email, tells companies sharing an email apart by name, and keeps answers as typed", async () => {
    const csv = [HEAD,
      'Acme Gutters LLC,1 Main St,,Pat Roe,555,pat@acme.test,Essentials,Gutters,yes,3,,Cash flow weekly,,',
      '"Duct Co, Inc. Dba Air Doctor",2 Oak,,Sam Lee,555,SAM@duct.test,,Cleaning,NO,0,Custom thing,,Sam Lee,sam@duct.test',
    ].join("\n");
    const plan = await planIntakeImport(csv);
    expect(plan.problems).toEqual([]);
    expect(plan.ready.map((r) => r.clientName).sort()).toEqual(["Acme Gutters LLC", "Duct Co"]);
    const gutters = plan.ready.find((r) => r.clientName === "Acme Gutters LLC")!;
    expect(gutters.answers).toEqual([
      { question: "Industry", answer: "Gutters" },
      { question: "Do you need assistance with accounting software setup or transition?", answer: "YES" },
      { question: "Number of 1099 contractors", answer: "3" },
      { question: "Specify the reports needed", answer: "Cash flow weekly" },
    ]);
    const duct = plan.ready.find((r) => r.clientName === "Duct Co")!;
    expect(duct.answers.map((a) => a.question)).toContain("Payor name");
    expect((await db.client.findMany({ where: { importedIntake: { not: undefined } } })).filter((c) => c.importedIntake).length).toBe(0); // preview writes nothing
    expect((await applyIntakeImport(plan.ready)).applied).toBe(2);
    const saved = await db.client.findFirstOrThrow({ where: { companyName: "Acme Gutters LLC" } });
    expect(saved.importedIntake).toEqual(gutters.answers);
    expect(saved.importedIntakeAt).not.toBeNull();
    expect((await db.client.findFirstOrThrow({ where: { companyName: "Acme Roofing LLC" } })).importedIntake).toBeNull();
    // the same file again replaces, never duplicates
    const again = await planIntakeImport(csv);
    expect(again.ready.every((r) => r.replaces)).toBe(true);
    await applyIntakeImport(again.ready);
    expect(await db.client.count({ where: { importedIntake: { not: undefined } } })).toBeGreaterThanOrEqual(2);
  });

  it("reports rows it can't place, skips clients who already did the portal's form, and leaves onboarding alone", async () => {
    const csv = [HEAD,
      'Acme Pavers,1 Main St,,Pat Roe,555,pat@acme.test,,Pavers,,,,,,',
      'Nobody Inc,9 Pine,,Zed,555,zed@nowhere.test,,Misc,,,,,,',
      'Fox Law,3 Elm,,Kim Fox,555,kim@fox.test,,Law,,,,,,',
      'Empty Co,4 Elm,,Sam Lee,555,sam@duct.test,,,,,,,,',
    ].join("\n");
    const plan = await planIntakeImport(csv);
    expect(plan.ready).toEqual([]);
    expect(plan.problems.map((p) => [p.client, p.error.slice(0, 22)])).toEqual([["Acme Pavers", "Matches 2 clients (Acm"], ["Nobody Inc", "No client in the porta"], ["Empty Co", "This row has no answer"]]);
    expect(plan.skipped.map((p) => p.client)).toEqual(["Fox Law"]);
    expect(await db.onboarding.count()).toBe(1);
  });

  it("finds a client under a similar name or email, marks it for a check, and still won't guess between two", async () => {
    await db.client.create({ data: { name: "Kate Moss", companyName: "Zeta Plumbing", email: "kate.moss@gmail.com", status: "CURRENT" } });
    await db.client.create({ data: { name: "Lou Dane", companyName: "Birch Cabinets LLC", email: "lou@birch.test", status: "CURRENT" } });
    await db.client.create({ data: { name: "Rosa Vega", companyName: "Vega Tile", email: "rosa@vega.test", status: "CURRENT" } });
    await db.client.create({ data: { name: "Ann One", companyName: "Maple Group", email: "ann@maple1.test", status: "CURRENT" } });
    await db.client.create({ data: { name: "Ann Two", companyName: "Maple Services LLC", email: "ann@maple2.test", status: "CURRENT" } });
    const csv = [HEAD,
      'Other name,1 Main,,Kate M,555,katemoss+bc@gmail.com,,Plumbing,YES,1,,,,',
      'Duct Services,2 Oak,,Someone,555,nobody@x.test,,Cleaning,NO,0,,,,',
      'Birch Cabinets and Doors Inc,3 Elm,,Someone,555,nobody2@x.test,,Wood,NO,0,,,,',
      'Totally Different Co,4 Elm,,"Vega, Rosa M.",555,nobody3@x.test,,Air,NO,0,,,,',
      'Maple,5 Elm,,Someone,555,nobody4@x.test,,Trees,NO,0,,,,',
    ].join("\n");
    const plan = await planIntakeImport(csv);
    const by = Object.fromEntries(plan.ready.map((r) => [r.clientName, r]));
    expect(by["Zeta Plumbing"].similar).toBe(true); // same Gmail address, written with dots and a +tag
    expect(by["Duct Co"].similar).toBe(true); // "Services" doesn't change who they are
    expect(by["Birch Cabinets LLC"].similar).toBe(true); // one name contains the other
    expect(by["Vega Tile"].similar).toBe(true); // "Vega, Rosa M." is Rosa Vega
    expect(plan.ready.map((r) => r.clientName).sort()).toEqual(["Birch Cabinets LLC", "Duct Co", "Vega Tile", "Zeta Plumbing"]);
    expect(plan.problems.map((p) => p.client)).toEqual(["Maple"]);
    expect(plan.problems[0].error).toMatch(/Matches 2 clients/);
  });

  it("copes with typing slips in the business name: numbering, an email address, a city in brackets, a DBA", async () => {
    await db.client.create({ data: { name: "Mia Cruz", companyName: "Mariscos Lobo", email: "mia@lobo.test", status: "CURRENT" } });
    await db.client.create({ data: { name: "Val Ortiz", companyName: "Valle's Roofing & Construction", email: "val@valle.test", status: "CURRENT" } });
    await db.client.create({ data: { name: "Jo Park", companyName: "Ideal Siding", email: "jo@ideal.test", status: "CURRENT" } });
    await db.client.create({ data: { name: "Kay Bell", companyName: "Keik Bakeshop", email: "kay@keik.test", status: "CURRENT" } });
    const csv = [HEAD,
      '2. Mariscos Lobo,1 Main,,Someone,555,x1@x.test,,Food,NO,0,,,,',
      "Valle's Roofing & Construction@gmail.com,2 Oak,,Someone,555,x2@x.test,,Roofing,NO,0,,,,",
      "EOS SIDING LLC D/b/a IDEAL SIDING (PITTSBURGH),3 Elm,,Someone,555,x3@x.test,,Siding,NO,0,,,,",
      "Golden Dragon DBA Keik Bakeshop,4 Elm,,Someone,555,x4@x.test,,Food,NO,0,,,,",
    ].join("\n");
    const plan = await planIntakeImport(csv);
    expect(plan.problems).toEqual([]);
    expect(plan.ready.map((r) => r.clientName).sort()).toEqual(["Ideal Siding", "Keik Bakeshop", "Mariscos Lobo", "Valle's Roofing & Construction"]);
  });

  it("reports how many client rows the file held, even when none can be saved", async () => {
    const csv = [HEAD,
      'Nobody Known Inc,1 Main,,Someone,555,nobody@x.test,,Food,NO,0,,,,',
      'Acme Gutters LLC,1 Main St,,Pat Roe,555,pat@acme.test,Essentials,Gutters,yes,3,,Cash flow weekly,,',
    ].join("\n");
    const plan = await planIntakeImport(csv);
    expect(plan.rows).toBe(2);
    expect(plan.ready).toHaveLength(1);
    expect(plan.problems).toHaveLength(1);
    expect((await planIntakeImport(HEAD)).rows).toBe(0);
  });

  it("refuses a file that isn't the intake sheet, and anyone without permission", async () => {
    expect((await planIntakeImport("a,b\n1,2")).error).toMatch(/Business Name/);
    sessionRef.current = mk("viewer1", "VIEWER");
    await expect(planIntakeImport(HEAD)).rejects.toThrow();
  });

  it("recognises one business under its other name", () => {
    expect(bizKey("The Smith & Sons Co., LLC")).toBe("smith and sons");
  });
});
