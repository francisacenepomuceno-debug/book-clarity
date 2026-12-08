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

  it("refuses a file that isn't the intake sheet, and anyone without permission", async () => {
    expect((await planIntakeImport("a,b\n1,2")).error).toMatch(/Business Name/);
    sessionRef.current = mk("viewer1", "VIEWER");
    await expect(planIntakeImport(HEAD)).rejects.toThrow();
  });

  it("recognises one business under its other name", () => {
    expect(bizKey("The Smith & Sons Co., LLC")).toBe("smith and sons");
  });
});
