import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";
import { ghlConfigured, ghlSendMessage, ghlUpsertContact } from "@/ghl/client";
import { writeAudit } from "@/audit/log";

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
  return null;
}

/** "•••• 1234", so a screen can say where a code went without showing the whole number. */
export const maskPhone = (phone: string) => `•••• ${phone.slice(-4)}`;

const hash = (userId: string, code: string) => createHash("sha256").update(`${userId}:${code}`).digest();

export type SendResult = { ok: true; to: string } | { ok: false; error: string };

/**
 * Texts a 6-digit sign-in code to the number the Super Admin (or the person) saved for this user. Staff security
 * messages are sent whether or not "client notices" are on. Limited to 3 texts per 15 minutes.
 */
export async function sendSmsCode(userId: string, send: typeof sendThroughGhl = sendThroughGhl): Promise<SendResult> {
  const u = await db.user.findUnique({ where: { id: userId } });
  if (!u?.phone) return { ok: false, error: "No mobile number is saved for you. Ask the Super Admin to add it, or use your authenticator app." };
  const recent = await db.loginCode.count({ where: { userId, createdAt: { gt: new Date(Date.now() - 15 * 60_000) } } });
  if (recent >= MAX_SENDS) return { ok: false, error: "Too many texts. Wait a few minutes, or use your authenticator app." };
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const row = await db.loginCode.create({ data: { userId, codeHash: hash(userId, code).toString("hex"), expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000) } });
  try {
    await send({ name: u.name, email: u.email, phone: u.phone, text: `Book Clarity portal sign-in code: ${code}. It expires in ${CODE_MINUTES} minutes. Never share it.` });
  } catch (e) {
    await db.loginCode.delete({ where: { id: row.id } });
    console.error("[sms-code] could not send:", (e as Error).message);
    return { ok: false, error: "The text could not be sent right now. Use your authenticator app, or ask the Super Admin." };
  }
  await writeAudit({ actorId: userId, action: "login_sms_sent", entity: "User", entityId: userId });
  return { ok: true, to: maskPhone(u.phone) };
}

async function sendThroughGhl(i: { name: string; email: string; phone: string; text: string }): Promise<void> {
  if (!ghlConfigured()) throw new Error("GHL not configured");
  const contactId = await ghlUpsertContact({ name: i.name, email: i.email, phone: i.phone });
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
