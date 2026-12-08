import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { resetDb } from "../helpers/db";

const sql = readFileSync(new URL("../../prisma/migrations/20261211120000_owner_referral_partners/migration.sql", import.meta.url), "utf8");
const apply = () => db.$executeRawUnsafe(sql);

describe("owner referral partners migration", () => {
  beforeEach(resetDb);

  it("adds Albert and Jose as referral partners linked to their executive", async () => {
    const albert = await db.executive.create({ data: { name: "Albert Assad" } });
    const jose = await db.executive.create({ data: { name: "Jose Cortes" } });
    await apply();
    const partners = await db.referralPartner.findMany({ orderBy: { name: "asc" } });
    expect(partners.map((p) => [p.name, p.executiveId, p.active])).toEqual([["Albert Assad", albert.id, true], ["Jose Cortes", jose.id, true]]);
  });

  it("is safe to run twice and keeps an existing partner's settings", async () => {
    const albert = await db.executive.create({ data: { name: "Albert Assad" } });
    await db.referralPartner.create({ data: { name: "Albert Assad", executiveId: albert.id, notes: "keep me" } });
    await apply();
    await apply();
    const partners = await db.referralPartner.findMany();
    expect(partners).toHaveLength(1);
    expect(partners[0].notes).toBe("keep me");
  });

  it("does nothing when no executive matches, and skips an inactive one", async () => {
    await db.executive.create({ data: { name: "Someone Else" } });
    await db.executive.create({ data: { name: "Jose Cortes", active: false } });
    await apply();
    expect(await db.referralPartner.count()).toBe(0);
  });
});
