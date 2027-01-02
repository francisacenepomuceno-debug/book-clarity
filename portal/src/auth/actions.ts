"use server";

import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { openTotp } from "@/lib/secretBox";
import { hashPassword, verifyPassword } from "@/auth/password";
import { totpStep } from "@/auth/totp";
import { checkSmsCode, sendLoginCode } from "@/auth/smsCode";
import { clearSessionCookie, getCurrentSession, setSessionCookie } from "@/auth/current";
import { requiresTwoFactor } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { clearFailures, clientIp, isLimited, recordFailure } from "@/auth/rateLimit";

export type FormState = { error?: string; email?: string };

const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;
const LOCKED = `Too many attempts. Try again in ${LOCK_MINUTES} minutes.`;
// Used to spend the same time on unknown emails as on real ones (no account discovery by timing).
const DUMMY_HASH = hashPassword("not-a-real-password");

async function recentFailures(action: string, entityId: string): Promise<number> {
  return db.auditLog.count({
    where: { action, entityId, at: { gt: new Date(Date.now() - LOCK_MINUTES * 60_000) } },
  });
}

// Password sign-in limits, per 15 minutes. The per-person-and-place limit is the tight one, so a stranger typing wrong
// passwords for someone's email from their own connection locks out only themselves, not that person. The wider
// limits stop one connection trying many emails, and many connections hammering one email.
const IP_MAX_FAILURES = 20;
const EMAIL_MAX_FAILURES = 30;

export async function loginAction(_: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const ip = await clientIp();
  const who = email.slice(0, 254);
  const pairKey = `login:${who}|${ip ?? "unknown"}`;
  const limits = [{ key: pairKey, max: MAX_FAILURES }, { key: `login-email:${who}`, max: EMAIL_MAX_FAILURES }, ...(ip ? [{ key: `login-ip:${ip}`, max: IP_MAX_FAILURES }] : [])];
  // A blocked attempt is refused before anything is written, so hammering the page cannot fill the audit log.
  if (await isLimited(limits)) return { error: LOCKED, email };

  const user = await db.user.findUnique({ where: { email } });
  const ok = await verifyPassword(password, user?.passwordHash ?? (await DUMMY_HASH));
  if (!user?.passwordHash || !ok) {
    await recordFailure(limits.map((l) => l.key));
    await writeAudit({ actorId: user?.id ?? null, action: "login_password_failed", entity: "Login", entityId: email });
    return { error: "Email or password is incorrect.", email };
  }
  await clearFailures(pairKey);
  await setSessionCookie({ userId: user.id, twoFactorVerified: false, sessionVersion: user.sessionVersion });
  await writeAudit({ actorId: user.id, action: "login_password_ok", entity: "User", entityId: user.id });
  redirect(requiresTwoFactor(user.role) ? "/login/2fa" : "/");
}

/**
 * Second step for Owners and Super Admins: the 6-digit code from the authenticator app, or the code texted to the
 * mobile number the Super Admin saved. An authenticator is still only ever set up by the Super Admin (never from the
 * browser), so a password alone can't bind a new device, and a text goes only to the number already on file.
 */
export async function verifyTotpAction(_: FormState, form: FormData): Promise<FormState> {
  const s = await getCurrentSession();
  if (!s) redirect("/login");
  const user = await db.user.findUniqueOrThrow({ where: { id: s.user.id } });
  if ((await recentFailures("login_2fa_failed", user.id)) >= MAX_FAILURES) return { error: LOCKED };

  const code = String(form.get("code") ?? "");
  const totpKey = openTotp(user.totpSecret);
  const step = totpKey ? totpStep(totpKey, code) : null;
  if (step !== null) {
    if (user.totpLastStep !== null && step <= user.totpLastStep) {
      return { error: "That code was already used. Wait for the next one." };
    }
    await db.user.update({ where: { id: user.id }, data: { totpLastStep: step, totpEnabled: true } });
    await writeAudit({ actorId: user.id, action: "login_2fa_ok", entity: "User", entityId: user.id, after: { method: "authenticator" } });
  } else if (await checkSmsCode(user.id, code)) {
    await writeAudit({ actorId: user.id, action: "login_2fa_ok", entity: "User", entityId: user.id, after: { method: "texted or emailed code" } });
  } else {
    await writeAudit({ actorId: user.id, action: "login_2fa_failed", entity: "User", entityId: user.id });
    return { error: "That code didn't match. Try the newest code from your app, text or email." };
  }
  await setSessionCookie({ userId: user.id, twoFactorVerified: true, sessionVersion: user.sessionVersion });
  redirect("/");
}

export type TextState = { error?: string; sentTo?: string };

/** Texts a sign-in code to the number saved for the person who has just entered their password. */
export async function sendTextCodeAction(): Promise<TextState> {
  const s = await getCurrentSession();
  if (!s) redirect("/login");
  const r = await sendLoginCode(s.user.id, "sms");
  return r.ok ? { sentTo: r.to } : { error: r.error };
}

/** Emails a sign-in code to the address on the account (for phones that can't receive texts, e.g. outside the US). */
export async function sendEmailCodeAction(): Promise<TextState> {
  const s = await getCurrentSession();
  if (!s) redirect("/login");
  const r = await sendLoginCode(s.user.id, "email");
  return r.ok ? { sentTo: r.to } : { error: r.error };
}

export async function logoutAction() {
  await clearSessionCookie();
  redirect("/login");
}
