import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { hashPassword } from "@/auth/password";
import { SESSION_COOKIE, signSession } from "@/auth/session";
import { getCurrentSession, setSessionCookie } from "@/auth/current";
import { changeOwnPassword, signOutEverywhere, signOutUser } from "@/users/account";
import { provisionUser } from "@/users/provision";
import { resetDb } from "../helpers/db";

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => { if (v) jar.set(k, v); else jar.delete(k); },
  }),
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));

async function signIn(userId: string, tfa = true) {
  const u = await db.user.findUniqueOrThrow({ where: { id: userId } });
  await setSessionCookie({ userId, twoFactorVerified: tfa, sessionVersion: u.sessionVersion });
  return jar.get(SESSION_COOKIE)!;
}

beforeEach(async () => {
  await resetDb();
  jar.clear();
});

describe("session revocation", () => {
  it("a token stops working once the person's session number is bumped", async () => {
    const u = await db.user.create({ data: { email: "a@x.co", name: "A", role: "ADMIN", passwordHash: await hashPassword("old-password-123") } });
    await signIn(u.id);
    expect((await getCurrentSession())?.user.id).toBe(u.id);
    await db.user.update({ where: { id: u.id }, data: { sessionVersion: { increment: 1 } } });
    expect(await getCurrentSession()).toBeNull();
  });

  it("tokens issued before this existed (no number) still work until something is revoked", async () => {
    const u = await db.user.create({ data: { email: "a@x.co", name: "A", role: "ADMIN" } });
    const t = await signSession({ userId: u.id, twoFactorVerified: false, sessionVersion: 0 });
    jar.set(SESSION_COOKIE, t);
    expect((await getCurrentSession())?.user.id).toBe(u.id);
  });

  it("changing my password signs out my other devices but keeps this one", async () => {
    const u = await db.user.create({ data: { email: "a@x.co", name: "A", role: "ADMIN", passwordHash: await hashPassword("old-password-123") } });
    const other = await signIn(u.id);
    const here = await signIn(u.id);
    expect(here).toBe(here);
    const r = await changeOwnPassword({ currentPassword: "old-password-123", newPassword: "a-new-password-1", confirm: "a-new-password-1" });
    expect(r).toEqual({ ok: true });
    expect((await getCurrentSession())?.user.id).toBe(u.id); // this device got a fresh token
    jar.set(SESSION_COOKIE, other);
    expect(await getCurrentSession()).toBeNull(); // the other device is out
  });

  it("Sign out everywhere ends my sessions, this one included", async () => {
    const u = await db.user.create({ data: { email: "a@x.co", name: "A", role: "ADMIN" } });
    const t = await signIn(u.id);
    expect(await signOutEverywhere()).toEqual({ ok: true });
    expect(jar.has(SESSION_COOKIE)).toBe(false);
    jar.set(SESSION_COOKIE, t);
    expect(await getCurrentSession()).toBeNull();
    expect(await db.auditLog.count({ where: { action: "sessions_revoked_self" } })).toBe(1);
  });

  it("the Super Admin can sign someone else out, but not themselves, and others can't", async () => {
    const boss = await db.user.create({ data: { email: "boss@x.co", name: "Boss", role: "SUPER_ADMIN" } });
    const staff = await db.user.create({ data: { email: "s@x.co", name: "S", role: "ADMIN" } });
    const staffToken = await signIn(staff.id);
    await signIn(boss.id);
    expect(await signOutUser(boss.id)).toMatchObject({ ok: false });
    expect(await signOutUser("nope")).toMatchObject({ ok: false });
    expect(await signOutUser(staff.id)).toEqual({ ok: true });
    expect((await getCurrentSession())?.user.id).toBe(boss.id); // the Super Admin is untouched
    jar.set(SESSION_COOKIE, staffToken);
    expect(await getCurrentSession()).toBeNull();
    expect(await db.auditLog.count({ where: { action: "sessions_revoked", entityId: staff.id } })).toBe(1);
    // an Admin can't do it to anyone
    await signIn(staff.id);
    expect(await signOutUser(boss.id)).toMatchObject({ ok: false, error: expect.stringMatching(/permission/) });
  });

  it("a reset (new password) signs the person out everywhere", async () => {
    await provisionUser({ email: "a@x.co", name: "A", role: "ADMIN" });
    const u = await db.user.findUniqueOrThrow({ where: { email: "a@x.co" } });
    const t = await signIn(u.id);
    await provisionUser({ email: "a@x.co", name: "A", role: "ADMIN" }, { reset: true });
    jar.set(SESSION_COOKIE, t);
    expect(await getCurrentSession()).toBeNull();
  });
});
