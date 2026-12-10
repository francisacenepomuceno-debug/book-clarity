import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { clientListCsv } from "@/clients/export";
import { GET } from "@/app/api/clients/export/route";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const mk = (id: string, role: string) => ({ user: { id, email: `${id}@bc.test`, name: id, role, totpEnabled: true }, twoFactorVerified: true });

beforeEach(async () => {
  await resetDb();
  await db.user.create({ data: { id: "owner1", email: "owner1@bc.test", name: "owner1", role: "OWNER" } });
  sessionRef.current = mk("owner1", "OWNER");
  await db.client.create({ data: { name: "Pat Roe", companyName: "Acme Roofing LLC", email: "pat@acme.test", phone: "555-1", status: "CURRENT" } });
  await db.client.create({ data: { name: "=Sam Lee", email: "sam@duct.test", status: "ONBOARDING", importedIntakeAt: new Date() } });
});

describe("client list download", () => {
  it("lists every client with contact details, sorted by company, and defuses spreadsheet formulas", async () => {
    const lines = (await clientListCsv()).trim().split("\r\n");
    expect(lines[0]).toBe('"Company","Contact name","Email","Phone","Status","Type","Package","Has intake answers"');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe('"","\'=Sam Lee","sam@duct.test","","ONBOARDING","DIRECT","","Yes"');
    expect(lines[2]).toBe('"Acme Roofing LLC","Pat Roe","pat@acme.test","555-1","CURRENT","DIRECT","","No"');
  });

  it("is a CSV download for an Owner and is refused for an Admin", async () => {
    const ok = await GET();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toMatch(/text\/csv/);
    expect(ok.headers.get("content-disposition")).toMatch(/book-clarity-clients\.csv/);
    sessionRef.current = mk("admin1", "ADMIN");
    expect((await GET()).status).toBe(403);
  });
});
