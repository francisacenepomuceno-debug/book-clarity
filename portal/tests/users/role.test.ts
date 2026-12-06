import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { can, requiresTwoFactor } from "@/auth/permissions";
import { changeUserRole } from "@/users/account";
import { provisionUser } from "@/users/provision";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const as = (id: string, role: string) => (sessionRef.current = { user: { id, email: `${id}@x.co`, name: id, role, totpEnabled: true }, twoFactorVerified: true });

let sa: string;
beforeEach(async () => {
  await resetDb();
  sa = (await db.user.create({ data: { email: "sa@x.co", name: "Super", role: "SUPER_ADMIN", totpEnabled: true, totpSecret: "S" } })).id;
  as(sa, "SUPER_ADMIN");
});

describe("Viewer user type", () => {
  it("can look at payments, commissions and onboarding, and change nothing", () => {
    for (const p of ["clients.view", "payments.view", "payments.viewAmounts", "commissions.view", "onboarding.view"] as const) expect(can("VIEWER", p)).toBe(true);
    for (const p of ["onboarding.manage", "commissions.markPaid", "discounts.apply", "ace.manage", "clients.pause", "clients.cancel", "clients.viewFinancials", "users.manage", "settings.manage", "reports.view"] as const) expect(can("VIEWER", p)).toBe(false);
  });
  it("Admins can still manage onboarding; Owners and the Super Admin too", () => {
    for (const r of ["ADMIN", "OWNER", "SUPER_ADMIN"] as const) expect(can(r, "onboarding.manage")).toBe(true);
  });
  it("signs in with a password only, like an Admin", async () => {
    expect(requiresTwoFactor("VIEWER")).toBe(false);
    const r = await provisionUser({ email: "v@x.co", name: "Vee", role: "VIEWER" });
    expect(r.totpSecret).toBeNull();
  });
});

describe("changing a user's type", () => {
  it("changes the role, is audited, and only the Super Admin can", async () => {
    const u = await provisionUser({ email: "a@x.co", name: "Al", role: "ADMIN" });
    const id = (await db.user.findUniqueOrThrow({ where: { email: u.email } })).id;
    as("o1", "OWNER");
    expect((await changeUserRole(id, "VIEWER")).ok).toBe(false);
    as(sa, "SUPER_ADMIN");
    expect(await changeUserRole(id, "VIEWER")).toEqual({ ok: true, role: "VIEWER" });
    expect((await db.user.findUniqueOrThrow({ where: { id } })).role).toBe("VIEWER");
    expect((await db.auditLog.findFirstOrThrow({ where: { action: "user_role_changed" } })).after).toMatchObject({ role: "VIEWER" });
    expect((await changeUserRole(id, "VIEWER")).ok).toBe(false);
  });
  it("moving up to Owner gives an authenticator key to set up; moving down drops it", async () => {
    await provisionUser({ email: "a@x.co", name: "Al", role: "ADMIN" });
    const id = (await db.user.findUniqueOrThrow({ where: { email: "a@x.co" } })).id;
    await changeUserRole(id, "OWNER");
    let u = await db.user.findUniqueOrThrow({ where: { id } });
    expect(u.totpSecret).toBeTruthy();
    expect(u.totpEnabled).toBe(false);
    await changeUserRole(id, "VIEWER");
    u = await db.user.findUniqueOrThrow({ where: { id } });
    expect(u.totpSecret).toBeNull();
  });
  it("Owner to Super Admin keeps their authenticator", async () => {
    await provisionUser({ email: "o@x.co", name: "Jo", role: "OWNER" });
    const before = await db.user.findUniqueOrThrow({ where: { email: "o@x.co" } });
    await changeUserRole(before.id, "SUPER_ADMIN");
    expect((await db.user.findUniqueOrThrow({ where: { id: before.id } })).totpSecret).toBe(before.totpSecret);
  });
  it("not your own, and never the last Super Admin", async () => {
    expect((await changeUserRole(sa, "OWNER")).ok).toBe(false);
    const other = await db.user.create({ data: { email: "sa2@x.co", name: "Two", role: "SUPER_ADMIN" } });
    await changeUserRole(other.id, "OWNER"); // fine: another Super Admin (the actor) remains
    expect((await db.user.findUniqueOrThrow({ where: { id: other.id } })).role).toBe("OWNER");
  });
});
