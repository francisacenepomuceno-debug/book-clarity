import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { paymentLinkRows, paymentLinksCsv } from "@/clients/paymentLinks";
import { verifyLink } from "@/lib/links";
import { GET } from "@/app/api/clients/payment-links/route";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const mk = (id: string, role: string) => ({ user: { id, email: `${id}@bc.test`, name: id, role, totpEnabled: true }, twoFactorVerified: true });

beforeEach(async () => {
  await resetDb();
  await db.user.create({ data: { id: "owner1", email: "owner1@bc.test", name: "owner1", role: "OWNER" } });
  sessionRef.current = mk("owner1", "OWNER");
  await db.client.create({ data: { id: "c_live", name: "Pat Roe", companyName: "Acme Roofing LLC", email: "pat@acme.test", status: "CURRENT", stripeCustomerId: "cus_live" } });
  await db.client.create({ data: { id: "c_formula", name: "=Sam Lee", email: "sam@duct.test", status: "CURRENT", stripeCustomerId: "cus_formula" } });
  await db.client.create({ data: { id: "c_ended", name: "Old Client", status: "ENDED", stripeCustomerId: "cus_old", endedAt: new Date() } });
  await db.client.create({ data: { id: "c_nostripe", name: "No Stripe", status: "ONBOARDING" } });
});

describe("payment update links", () => {
  it("lists only clients who can use the update page, each with a valid signed link", async () => {
    const rows = await paymentLinkRows("https://portal.test");
    expect(rows.map((r) => r.clientId).sort()).toEqual(["c_formula", "c_live"]);
    const live = rows.find((r) => r.clientId === "c_live")!;
    expect(live.link.startsWith("https://portal.test/pay/update/")).toBe(true);
    const token = live.link.split("/pay/update/")[1];
    expect(verifyLink("update-payment", token)).toBe("c_live");
    // a link for one client never opens another
    expect(verifyLink("update-payment", `c_formula.${token.split(".")[1]}`)).toBeNull();
  });

  it("writes a CSV that defuses spreadsheet formulas", async () => {
    const csv = paymentLinksCsv(await paymentLinkRows("https://portal.test"));
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe('"Company","Contact name","Email","Status","Package","Payment update link","This account only link"');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain("'=Sam Lee");
    expect(lines[2]).toContain("Acme Roofing LLC");
  });

  it("is a logged CSV download for an Owner and refused for an Admin and a Viewer", async () => {
    const ok = await GET();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toMatch(/text\/csv/);
    expect(ok.headers.get("content-disposition")).toMatch(/book-clarity-payment-links\.csv/);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const audit = await db.auditLog.findFirst({ where: { action: "payment_links_exported" } });
    expect(audit?.actorId).toBe("owner1");
    expect((audit?.after as { count: number }).count).toBe(2);
    sessionRef.current = mk("admin1", "ADMIN");
    expect((await GET()).status).toBe(403);
    sessionRef.current = mk("viewer1", "VIEWER");
    expect((await GET()).status).toBe(403);
    expect(await db.auditLog.count({ where: { action: "payment_links_exported" } })).toBe(1);
  });

  it("explains itself instead of failing when AUTH_SECRET is not set to a real value", async () => {
    const prev = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = "short";
    try {
      const r = await GET();
      expect(r.status).toBe(503);
      expect(await db.auditLog.count({ where: { action: "payment_links_exported" } })).toBe(0);
    } finally {
      process.env.AUTH_SECRET = prev;
    }
  });
});
