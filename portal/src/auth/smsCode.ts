import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";
import { ghlConfigured, ghlSendMessage, ghlUpsertContact } from "@/ghl/client";
import { writeAudit } from "@/audit/log";
import { withLogo } from "@/notify/brand";

export const CODE_MINUTES = 10;
const MAX_SENDS = 3; // per 15 minutes
const MAX_TRIES = 5; // per code

/** A US-style or international number as +E.164, or null if it doesn't look like a mobile number. */
export function normalizePhone(raw: string): string | null {
  const t = raw.trim();
  if (!t) return null;
  const digits = t.replace(/\D/g, "");
  if (t.startsWith("+")) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  if (digits.length === 11 && digits.startsWith("09")) return `+63${digits.slice(1)}`; // Philippine mobile, local format
  return null;
}

/** "•••• 1234", so a screen can say where a code went without showing the whole number. */
export const maskPhone = (phone: string) => `•••• ${phone.slice(-4)}`;

/** Keyed with AUTH_SECRET, so a copy of the database alone can't be used to work out a live 6-digit code. */
const hash = (userId: string, code: string) => createHmac("sha256", process.env.AUTH_SECRET ?? "").update(`${userId}:${code}`).digest();

/** "j•••@example.com", so a screen can say where a code went without showing the whole address. */
export const maskEmail = (email: string) => {
  const [local, domain] = email.split("@");
  return domain ? `${local.slice(0, 1)}•••@${domain}` : "your email";
};

export type SendResult = { ok: true; to: string } | { ok: false; error: string };
export type CodeChannel = "sms" | "email";
type CodeSender = (i: { name: string; email: string; phone: string | null; text: string; channel: CodeChannel; code: string }) => Promise<void>;

/**
 * Sends a 6-digit sign-in code by text (to the saved mobile number) or by email (to the address on the account, for
 * people whose number can't receive texts, e.g. outside the US). Staff security messages are sent whether or not
 * "client notices" are on. Texts and emails share one limit: 3 per 15 minutes.
 */
export async function sendLoginCode(userId: string, channel: CodeChannel, send: CodeSender = sendThroughGhl): Promise<SendResult> {
  const u = await db.user.findUnique({ where: { id: userId } });
  if (channel === "sms" && !u?.phone) return { ok: false, error: "No mobile number is saved for you. Ask the Super Admin to add it, or use your authenticator app or email." };
  if (channel === "email" && !u?.email) return { ok: false, error: "No email address is saved for you." };
  if (!u) return { ok: false, error: "Account not found." };
  const recent = await db.loginCode.count({ where: { userId, createdAt: { gt: new Date(Date.now() - 15 * 60_000) } } });
  if (recent >= MAX_SENDS) return { ok: false, error: "Too many codes requested. Wait a few minutes, or use your authenticator app." };
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const row = await db.loginCode.create({ data: { userId, codeHash: hash(userId, code).toString("hex"), expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000) } });
  try {
    await send({ name: u.name, email: u.email, phone: u.phone, channel, code, text: `Book Clarity portal sign-in code: ${code}. It expires in ${CODE_MINUTES} minutes. Never share it.` });
  } catch (e) {
    await db.loginCode.delete({ where: { id: row.id } });
    console.error("[login-code] could not send:", (e as Error).message);
    await recordCodeFailure(u.id, channel, u.email, (e as Error).message);
    return { ok: false, error: channel === "sms" ? "The text could not be sent right now. Try the email option or your authenticator app." : "The email could not be sent right now. Use your authenticator app, or ask the Super Admin." };
  }
  await writeAudit({ actorId: userId, action: channel === "sms" ? "login_sms_sent" : "login_email_sent", entity: "User", entityId: userId });
  return { ok: true, to: channel === "sms" ? maskPhone(u.phone!) : maskEmail(u.email) };
}

/** Texts a sign-in code (kept for existing callers). */
export const sendSmsCode = (userId: string, send?: CodeSender) => sendLoginCode(userId, "sms", send);

async function sendThroughGhl(i: Parameters<CodeSender>[0]): Promise<void> {
  if (!ghlConfigured()) throw new Error("GHL not configured");
  if (i.channel === "email") {
    const contactId = await ghlUpsertContact({ name: i.name, email: i.email });
    await ghlSendMessage({
      contactId,
      type: "Email",
      subject: `Your Book Clarity sign-in code: ${i.code}`,
      html: withLogo(`<p>Your Book Clarity portal sign-in code is:</p><p style="font-size:24px;font-weight:700;letter-spacing:4px">${i.code}</p><p>It expires in ${CODE_MINUTES} minutes. Never share it. If you didn't try to sign in, ignore this email.</p>`),
    });
    return;
  }
  const contactId = await ghlUpsertContact({ name: i.name, email: i.email, phone: i.phone ?? undefined });
  await ghlSendMessage({ contactId, type: "SMS", message: i.text });
}

/** True (once) if this is the newest unexpired code sent to the user. Wrong guesses are counted; 5 burns the code. */
export async function checkSmsCode(userId: string, code: string): Promise<boolean> {
  const clean = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(clean)) return false;
  const row = await db.loginCode.findFirst({ where: { userId, usedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" } });
  if (!row || row.attempts >= MAX_TRIES) return false;
  const ok = timingSafeEqual(hash(userId, clean), Buffer.from(row.codeHash, "hex"));
  if (!ok) {
    await db.loginCode.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
    return false;
  }
  // Single use: only the request that flips usedAt wins.
  const used = await db.loginCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  return used.count === 1;
}

/**
 * Leaves the real reason a sign-in code could not be sent on the Messages page (status Failed), so staff can read it
 * without server logs. Holds no code and no message body. Never throws: a failed record must not change the sign-in result.
 */
async function recordCodeFailure(userId: string, channel: CodeChannel, email: string, reason: string): Promise<void> {
  try {
    await db.notification.create({
      data: { key: `login-code-failed:${userId}:${Date.now()}`, kind: "login_code_failed", to: maskEmail(email), channels: channel, status: "FAILED", error: reason.slice(0, 400), attempts: 1 },
    });
  } catch (e) {
    console.error("[login-code] could not record the failure:", (e as Error).message);
  }
}
