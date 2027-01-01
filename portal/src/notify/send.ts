import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { ghlConfigured, ghlEnsureContactEmail, ghlSendMessage, ghlUpsertContact } from "@/ghl/client";
import { looksLikeName } from "@/notify/templates";
import { noticesOn } from "@/settings/launch";
import { previewBlocksMessages } from "@/lib/deployEnv";
import { withLogo } from "./brand";

export const MAX_ATTEMPTS = 2;

export type Notice = {
  /** Unique per notice, e.g. `failed:<invoice>:3`. A key is sent at most once. */
  key: string;
  kind: string;
  clientId?: string;
  to: { name: string; email?: string | null; phone?: string | null; ghlContactId?: string | null };
  email?: { subject: string; html: string };
  sms?: string;
  /**
   * A staff-only operational alert (for example "Stripe payments are not reaching the portal"). It goes out whether or
   * not "Client notices" is on, like staff sign-in codes. Never set this on a message to a client.
   */
  staff?: boolean;
};

export type SendResult = "SENT" | "SKIPPED" | "FAILED" | "DUPLICATE";

/** Claims the key: a new row, or a FAILED row that still has a retry left. */
async function claim(n: Notice): Promise<boolean> {
  const to = [n.to.email, n.to.phone].filter(Boolean).join(" / ") || null;
  const content = { subject: n.email?.subject ?? null, bodyHtml: n.email?.html ? withLogo(n.email.html) : null, smsText: n.sms ?? null };
  try {
    await db.notification.create({ data: { key: n.key, kind: n.kind, clientId: n.clientId ?? null, to, status: "PENDING", ...content } });
    return true;
  } catch (e) {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
    const retried = await db.notification.updateMany({
      where: { key: n.key, status: "FAILED", attempts: { lt: MAX_ATTEMPTS } },
      data: { status: "PENDING", ...content },
    });
    return retried.count === 1;
  }
}

/** Sends a notice through GHL (email and/or SMS). Never throws; always leaves a log row. */
export async function sendNotice(n: Notice): Promise<SendResult> {
  try {
    return await sendNoticeInner(n);
  } catch (e) {
    console.error(`[notify] ${n.key} could not be recorded:`, (e as Error).message);
    return "FAILED";
  }
}

async function sendNoticeInner(n: Notice): Promise<SendResult> {
  // A preview deployment never sends, and leaves no log row: it may share the live database, and a row here would use
  // up the notice's key so the live site never sent it.
  if (previewBlocksMessages()) return "SKIPPED";
  if (!(await claim(n))) return "DUPLICATE";
  const finish = (status: "SENT" | "SKIPPED" | "FAILED", extra: { error?: string; channels?: string } = {}) =>
    db.notification.update({
      where: { key: n.key },
      data: {
        status,
        error: extra.error ?? null,
        channels: extra.channels ?? "",
        ...(status === "FAILED" ? { attempts: { increment: 1 } } : {}),
        ...(status === "SENT" ? { sentAt: new Date() } : {}),
      },
    });

  if (!n.staff && !(await noticesOn())) {
    await finish("SKIPPED", { error: "Notices aren't turned on yet (Super Admin: Launch page)" });
    return "SKIPPED";
  }
  if (process.env.NODE_ENV === "production" && !process.env.PORTAL_BASE_URL) {
    await finish("SKIPPED", { error: "PORTAL_BASE_URL not set (links would be wrong)" });
    return "SKIPPED";
  }
  if (!ghlConfigured()) {
    await finish("SKIPPED", { error: "GHL not configured" });
    return "SKIPPED";
  }
  const channels = [n.email && n.to.email ? "email" : null, n.sms && n.to.phone ? "sms" : null].filter(Boolean) as string[];
  if (channels.length === 0) {
    await finish("SKIPPED", { error: "no contact details" });
    return "SKIPPED";
  }

  let contactId = n.to.ghlContactId ?? null;
  try {
    if (!contactId) {
      // Never overwrite a contact's real name in GHL with a placeholder or an email address.
      contactId = await ghlUpsertContact({ ...(looksLikeName(n.to.name) ? { name: n.to.name } : {}), email: n.to.email, phone: n.to.phone });
      if (n.clientId) await db.client.updateMany({ where: { id: n.clientId }, data: { ghlContactId: contactId } });
    }
  } catch (e) {
    await finish("FAILED", { error: `contact: ${(e as Error).message}`.slice(0, 500) });
    return "FAILED";
  }

  // Each channel separately: if email went out but SMS failed, the notice counts as sent (no duplicate email on retry).
  const ok: string[] = [];
  const errors: string[] = [];
  for (const ch of channels) {
    try {
      if (ch === "email") contactId = await sendEmail(contactId, n);
      else await ghlSendMessage({ contactId, type: "SMS", message: n.sms! });
      ok.push(ch);
    } catch (e) {
      errors.push(`${ch}: ${(e as Error).message}`);
    }
  }
  if (ok.length > 0) {
    await finish("SENT", { channels: ok.join(","), error: errors.length ? errors.join("; ").slice(0, 500) : undefined });
    return "SENT";
  }
  console.error(`[notify] ${n.key} failed:`, errors.join("; "));
  await finish("FAILED", { error: errors.join("; ").slice(0, 500), channels: channels.join(",") });
  return "FAILED";
}

/**
 * Emails the address the portal has on file. GHL only accepts an address that is on the contact, so when the contact
 * was matched earlier under a different primary email, the portal's address is added to it (or, if another contact
 * already has that address, that contact is used and remembered) and the send is retried. Returns the contact used.
 */
async function sendEmail(contactId: string, n: Notice): Promise<string> {
  const msg = (id: string) => ({ contactId: id, type: "Email" as const, subject: n.email!.subject, html: withLogo(n.email!.html), emailTo: n.to.email ?? undefined });
  try {
    await ghlSendMessage(msg(contactId));
    return contactId;
  } catch (e) {
    if (!n.to.email || !/INVALID_EMAILTO|emailTo is not under/i.test((e as Error).message)) throw e;
    const id = await ghlEnsureContactEmail(contactId, n.to.email);
    // GHL keeps addresses in lower case and compares `emailTo` exactly, so an address typed with capitals ("Jo@x.com")
    // is refused even when the contact has it. The retry sends it lower-cased.
    await ghlSendMessage({ ...msg(id), emailTo: n.to.email.trim().toLowerCase() });
    if (id !== contactId && n.clientId) await db.client.updateMany({ where: { id: n.clientId }, data: { ghlContactId: id } });
    return id;
  }
}
