import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/auth/password";
import { changeOwnPassword, showAuthenticatorSetup, updateOwnDetails } from "@/users/account";
import { provisionUser } from "@/users/provision";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
const cookie = vi.hoisted(() => ({ set: [] as unknown[], cleared: 0 }));
vi.mock("@/auth/current", () => ({
  getCurrentSession: async () => sessionRef.current,
  setSessionCookie: async (c: unknown) => { cookie.set.push(c); },
  clearSessionCookie: async () => { cookie.cleared++; },
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const as = (u: { id: string; email: string; name: string; role: string }, verified = true) => (sessionRef.current = { user: { ...u, totpEnabled: true }, twoFactorVerified: verified });

let meId = "";
beforeEach(async () => {
  await resetDb();
  const u = await db.user.create({ data: { email: "jose@x.co", name: "Jose", role: "OWNER", passwordHash: await hashPassword("old-password-123") } });
  meId = u.id;
  as({ id: u.id, email: u.email, name: u.name, role: "OWNER" });
});

describe("my account", () => {
  it("changes my name freely; changing the email needs my current password and an unused address", async () => {
    expect(await updateOwnDetails({ name: " Jose  Cortes ", email: "jose@x.co", currentPassword: "" })).toEqual({ ok: true });
    expect((await db.user.findUniqueOrThrow({ where: { id: meId } })).name).toBe("Jose Cortes");
    expect((await updateOwnDetails({ name: "Jose", email: "new@x.co", currentPassword: "wrong" })).ok).toBe(false);
    await db.user.create({ data: { email: "taken@x.co", name: "T", role: "ADMIN" } });
    expect((await updateOwnDetails({ name: "Jose", email: "Taken@x.co", currentPassword: "old-password-123" })).ok).toBe(false);
    expect(await updateOwnDetails({ name: "Jose", email: " New@X.co ", currentPassword: "old-password-123" })).toEqual({ ok: true });
    expect((await db.user.findUniqueOrThrow({ where: { id: meId } })).email).toBe("new@x.co");
    expect(await db.auditLog.count({ where: { action: "account_details_changed" } })).toBe(2);
  });

  it("saves my mobile number for text codes, needing my current password and a real number", async () => {
    expect((await updateOwnDetails({ name: "Jose", email: "jose@x.co", phone: "(305) 555-0123", currentPassword: "wrong" })).ok).toBe(false);
    expect((await updateOwnDetails({ name: "Jose", email: "jose@x.co", phone: "123", currentPassword: "old-password-123" })).ok).toBe(false);
    expect(await updateOwnDetails({ name: "Jose", email: "jose@x.co", phone: "(305) 555-0123", currentPassword: "old-password-123" })).toEqual({ ok: true });
    expect((await db.user.findUniqueOrThrow({ where: { id: meId } })).phone).toBe("+13055550123");
  });

  it("changes my password only with the right current one, 12+ characters, typed twice", async () => {
    expect((await changeOwnPassword({ currentPassword: "old-password-123", newPassword: "short", confirm: "short" })).ok).toBe(false);
    expect((await changeOwnPassword({ currentPassword: "old-password-123", newPassword: "a-new-password-1", confirm: "different-pass-1" })).ok).toBe(false);
    expect((await changeOwnPassword({ currentPassword: "nope-nope-nope", newPassword: "a-new-password-1", confirm: "a-new-password-1" })).ok).toBe(false);
    expect(await changeOwnPassword({ currentPassword: "old-password-123", newPassword: "a-new-password-1", confirm: "a-new-password-1" })).toEqual({ ok: true });
    const u = await db.user.findUniqueOrThrow({ where: { id: meId } });
    expect(await verifyPassword("a-new-password-1", u.passwordHash!)).toBe(true);
    expect(await verifyPassword("old-password-123", u.passwordHash!)).toBe(false);
  });

  it("locks guessing of the current password after 5 wrong tries", async () => {
    for (let i = 0; i < 5; i++) await changeOwnPassword({ currentPassword: "bad", newPassword: "a-new-password-1", confirm: "a-new-password-1" });
    const r = await changeOwnPassword({ currentPassword: "old-password-123", newPassword: "a-new-password-1", confirm: "a-new-password-1" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Too many/);
  });

  it("an Owner who hasn't passed the authenticator step can't use the account page", async () => {
    as({ id: meId, email: "jose@x.co", name: "Jose", role: "OWNER" }, false);
    await expect(updateOwnDetails({ name: "X", email: "jose@x.co", currentPassword: "" })).rejects.toThrow(/REDIRECT:\/login\/2fa/);
  });
});

describe("showing the authenticator setup again", () => {
  it("the Super Admin sees the same key for someone who hasn't started using it, without changing their password; never once it's in use or for Owners", async () => {
    const p = await provisionUser({ email: "albert@x.co", name: "Albert", role: "OWNER" });
    const albert = await db.user.findUniqueOrThrow({ where: { email: "albert@x.co" } });
    as({ id: "boss", email: "b@x.co", name: "Boss", role: "SUPER_ADMIN" });
    const r = await showAuthenticatorSetup(albert.id);
    expect(r).toMatchObject({ ok: true, totpSecret: p.totpSecret, email: "albert@x.co" });
    expect(await verifyPassword(p.password, (await db.user.findUniqueOrThrow({ where: { id: albert.id } })).passwordHash!)).toBe(true);
    expect(await db.auditLog.count({ where: { action: "authenticator_setup_shown" } })).toBe(1);
    await db.user.update({ where: { id: albert.id }, data: { totpEnabled: true } });
    expect((await showAuthenticatorSetup(albert.id)).ok).toBe(false);
    await db.user.update({ where: { id: albert.id }, data: { totpEnabled: false } });
    as({ id: meId, email: "jose@x.co", name: "Jose", role: "OWNER" });
    expect(await showAuthenticatorSetup(albert.id)).toEqual({ ok: false, error: "You don't have permission to do that." });
  });
});

describe("every role signs in with a second step", () => {
  it("an Admin without the second step can't use the account page, and the Super Admin can make a setup key for someone added before this", async () => {
    const admin = await db.user.create({ data: { email: "ad@x.co", name: "Ad", role: "ADMIN", passwordHash: await hashPassword("old-password-123") } });
    as({ id: admin.id, email: admin.email, name: admin.name, role: "ADMIN" }, false);
    await expect(updateOwnDetails({ name: "X", email: "ad@x.co", currentPassword: "" })).rejects.toThrow(/REDIRECT:\/login\/2fa/);

    const sa = await db.user.create({ data: { email: "sa@x.co", name: "Sa", role: "SUPER_ADMIN" } });
    as({ id: sa.id, email: sa.email, name: sa.name, role: "SUPER_ADMIN" });
    const r = await showAuthenticatorSetup(admin.id); // Ad has no key yet: one is made, not yet in use
    expect(r.ok).toBe(true);
    const after = await db.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect(after.totpSecret).toBeTruthy();
    expect(after.totpEnabled).toBe(false);
    if (r.ok) expect(r.totpSecret).toBe(after.totpSecret);
    const again = await showAuthenticatorSetup(admin.id); // showing again gives the same key
    if (again.ok) expect(again.totpSecret).toBe(after.totpSecret);
  });
});
