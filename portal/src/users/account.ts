import type { Prisma, Role } from "@prisma/client";
import { db } from "@/lib/db";
import { generateTotpSecret } from "@/auth/totp";
import { ROLES, ROLE_LABEL } from "@/users/roles";
import { clearSessionCookie, getCurrentSession, setSessionCookie } from "@/auth/current";
import { hashPassword, verifyPassword } from "@/auth/password";
import { ForbiddenError, requirePermission, requiresTwoFactor, type SessionUser } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { redirect } from "next/navigation";
import { normalizePhone } from "@/auth/smsCode";

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MIN_PASSWORD = 12;
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

/** The signed-in staff member (any role). Owners and Super Admins must have passed the authenticator step. */
export async function requireSignedIn(): Promise<SessionUser> {
  const s = await getCurrentSession();
  if (!s) redirect("/login");
  if (requiresTwoFactor(s.user.role) && !s.twoFactorVerified) redirect("/login/2fa");
  return s.user;
}

/** Checks the person's current password, with the same lock-out as signing in (5 wrong tries, then 15 minutes). */
async function confirmPassword(userId: string, password: string): Promise<string | null> {
  const failures = await db.auditLog.count({ where: { action: "account_password_failed", entityId: userId, at: { gt: new Date(Date.now() - LOCK_MINUTES * 60_000) } } });
  if (failures >= MAX_FAILURES) return `Too many wrong passwords. Try again in ${LOCK_MINUTES} minutes.`;
  const u = await db.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  if (u?.passwordHash && (await verifyPassword(password, u.passwordHash))) return null;
  await writeAudit({ actorId: userId, action: "account_password_failed", entity: "User", entityId: userId });
  return "Your current password is not right.";
}

/** Your own name, and your sign-in email (changing the email needs your current password). */
export async function updateOwnDetails(i: { name: string; email: string; phone?: string; currentPassword: string }): Promise<Result> {
  const me = await requireSignedIn();
  const name = i.name.trim().replace(/\s+/g, " ");
  const email = i.email.trim().toLowerCase();
  if (!name) return { ok: false, error: "Enter your name." };
  if (!EMAIL.test(email)) return { ok: false, error: "Enter a valid email address." };
  const emailChanged = email !== me.email;
  const cur = await db.user.findUniqueOrThrow({ where: { id: me.id }, select: { phone: true } });
  let phone = cur.phone;
  if (i.phone !== undefined) {
    phone = i.phone.trim() ? normalizePhone(i.phone) : null;
    if (i.phone.trim() && !phone) return { ok: false, error: "Enter a valid mobile number, e.g. (305) 555-0123." };
  }
  const phoneChanged = phone !== cur.phone;
  if (emailChanged || phoneChanged) {
    const bad = await confirmPassword(me.id, i.currentPassword);
    if (bad) return { ok: false, error: bad };
    if (emailChanged && (await db.user.findUnique({ where: { email } }))) return { ok: false, error: "Another user already has that email." };
  }
  if (!emailChanged && !phoneChanged && name === me.name) return { ok: true };
  await db.user.update({ where: { id: me.id }, data: { name, email, phone } });
  await writeAudit({ actorId: me.id, action: "account_details_changed", entity: "User", entityId: me.id, before: { name: me.name, email: me.email, phone: cur.phone }, after: { name, email, phone } });
  return { ok: true };
}

export async function changeOwnPassword(i: { currentPassword: string; newPassword: string; confirm: string }): Promise<Result> {
  const me = await requireSignedIn();
  if (i.newPassword.length < MIN_PASSWORD) return { ok: false, error: `Use at least ${MIN_PASSWORD} characters.` };
  if (i.newPassword !== i.confirm) return { ok: false, error: "The two new passwords don't match." };
  const bad = await confirmPassword(me.id, i.currentPassword);
  if (bad) return { ok: false, error: bad };
  // A new password signs out every other device. This one stays signed in: it is handed a fresh token.
  const updated = await db.user.update({ where: { id: me.id }, data: { passwordHash: await hashPassword(i.newPassword), sessionVersion: { increment: 1 } }, select: { sessionVersion: true } });
  const s = await getCurrentSession();
  await setSessionCookie({ userId: me.id, twoFactorVerified: s?.twoFactorVerified ?? false, sessionVersion: updated.sessionVersion });
  await writeAudit({ actorId: me.id, action: "account_password_changed", entity: "User", entityId: me.id });
  return { ok: true };
}

/** Signs you out on every device, this one included. Use it if a phone or computer was lost or shared. */
export async function signOutEverywhere(): Promise<Result> {
  const me = await requireSignedIn();
  await db.user.update({ where: { id: me.id }, data: { sessionVersion: { increment: 1 } } });
  await writeAudit({ actorId: me.id, action: "sessions_revoked_self", entity: "User", entityId: me.id });
  await clearSessionCookie();
  return { ok: true };
}

/**
 * Super Admin: signs another person out on every device, without changing their password. For a lost phone or a
 * session that may be in the wrong hands. (To lock out someone who has left, press "New password": that also signs
 * them out, and they are never told the new one.) Not for your own account: use "Sign out everywhere" on My account.
 */
export async function signOutUser(userId: string): Promise<Result> {
  let actor;
  try {
    actor = await requirePermission("users.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "You don't have permission to do that." };
    throw e;
  }
  if (userId === actor.id) return { ok: false, error: "To sign yourself out everywhere, use My account." };
  const u = await db.user.findUnique({ where: { id: userId } });
  if (!u) return { ok: false, error: "User not found." };
  await db.user.update({ where: { id: u.id }, data: { sessionVersion: { increment: 1 } } });
  await writeAudit({ actorId: actor.id, action: "sessions_revoked", entity: "User", entityId: u.id });
  return { ok: true };
}

/**
 * Super Admin: shows an authenticator key (and QR) again for someone who hasn't started using it yet, without
 * changing their password. Never for an authenticator already in use. Only the Super Admin can do this: showing
 * it to a password-only sign-in would let a stolen password register a new device.
 */
export async function showAuthenticatorSetup(userId: string): Promise<Result<{ email: string; name: string; totpSecret: string; otpauthUrl: string }>> {
  let actor;
  try {
    actor = await requirePermission("users.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "You don't have permission to do that." };
    throw e;
  }
  const u = await db.user.findUnique({ where: { id: userId } });
  if (!u) return { ok: false, error: "User not found." };
  if (!u.totpSecret) return { ok: false, error: `${u.name} doesn't use an authenticator.` };
  if (u.totpEnabled) return { ok: false, error: `${u.name} is already using their authenticator. Use "New password" to start over.` };
  const { authenticator } = await import("otplib");
  await writeAudit({ actorId: actor.id, action: "authenticator_setup_shown", entity: "User", entityId: u.id });
  return { ok: true, email: u.email, name: u.name, totpSecret: u.totpSecret, otpauthUrl: authenticator.keyuri(u.email, "Book Clarity Portal", u.totpSecret) };
}

/** Super Admin: saves (or clears) the mobile number a person's sign-in codes are texted to. */
export async function setUserPhone(userId: string, raw: string): Promise<Result<{ phone: string | null }>> {
  let actor;
  try {
    actor = await requirePermission("users.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "You don't have permission to do that." };
    throw e;
  }
  const u = await db.user.findUnique({ where: { id: userId } });
  if (!u) return { ok: false, error: "User not found." };
  const phone = raw.trim() ? normalizePhone(raw) : null;
  if (raw.trim() && !phone) return { ok: false, error: "Enter a valid mobile number, e.g. (305) 555-0123." };
  await db.user.update({ where: { id: u.id }, data: { phone } });
  await writeAudit({ actorId: actor.id, action: "user_phone_set", entity: "User", entityId: u.id, before: { phone: u.phone }, after: { phone } });
  return { ok: true, phone };
}

/**
 * Super Admin: changes a user's type. Not your own (so the last person who can fix things can't lock themselves
 * out) and never the last Super Admin. Moving someone up to Owner or Super Admin gives them an authenticator key to
 * set up ("Show authenticator"); moving them down to Admin or Viewer drops it. Takes effect on their next click.
 */
export async function changeUserRole(userId: string, role: Role): Promise<Result<{ role: Role }>> {
  let actor;
  try {
    actor = await requirePermission("users.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "You don't have permission to do that." };
    throw e;
  }
  if (!ROLES.includes(role)) return { ok: false, error: "Pick a user type." };
  if (userId === actor.id) return { ok: false, error: "You can't change your own user type." };
  const u = await db.user.findUnique({ where: { id: userId } });
  if (!u) return { ok: false, error: "User not found." };
  if (u.role === role) return { ok: false, error: `${u.name} is already ${ROLE_LABEL[role]}.` };
  if (u.role === "SUPER_ADMIN" && (await db.user.count({ where: { role: "SUPER_ADMIN" } })) <= 1) {
    return { ok: false, error: "There must always be one Super Admin." };
  }
  const wasStrong = requiresTwoFactor(u.role);
  const isStrong = requiresTwoFactor(role);
  let totp: Prisma.UserUpdateInput = {};
  if (isStrong && !wasStrong) {
    const t = generateTotpSecret(u.email);
    totp = { totpSecret: t.secret, totpEnabled: false, totpLastStep: null };
  } else if (!isStrong && wasStrong) {
    totp = { totpSecret: null, totpEnabled: false, totpLastStep: null };
  }
  await db.user.update({ where: { id: u.id }, data: { role, ...totp } });
  await writeAudit({ actorId: actor.id, action: "user_role_changed", entity: "User", entityId: u.id, before: { role: u.role }, after: { role } });
  return { ok: true, role };
}
