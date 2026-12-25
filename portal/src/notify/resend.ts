import { randomUUID } from "node:crypto";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { db } from "@/lib/db";
import { sendNotice } from "@/notify/send";

export type ResendResult = { ok: true; sentTo: string } | { ok: false; error: string };

/**
 * Owners / Super Admin: send a notice that FAILED, or was NOT SENT (Client notices were off, no contact details), again, with the exact subject, email and text it had. Goes to the
 * client's contact details as they are now (so fix a wrong email or switch DND off in GHL first). Each press is its own
 * notice (a notice key sends once), but a notice that has already been resent successfully can't be resent twice.
 * The old wording and dates are kept as they were, so check an old notice still makes sense before resending it.
 */
export async function resendFailedNotice(notificationId: string): Promise<ResendResult> {
  let actor;
  try {
    actor = await requirePermission("ace.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "Only Owners can resend messages." };
    throw e;
  }
  const n = await db.notification.findUnique({ where: { id: notificationId } });
  if (!n) return { ok: false, error: "Message not found." };
  if (n.status !== "FAILED" && n.status !== "SKIPPED") return { ok: false, error: "Only messages that failed or were not sent can be resent." };
  if (!n.subject && !n.smsText) return { ok: false, error: "The text of this message wasn't saved, so it can't be resent." };
  const already = await db.notification.findFirst({ where: { key: { startsWith: `resend:${n.id}:` }, status: "SENT" }, select: { id: true } });
  if (already) return { ok: false, error: "This message was already resent." };

  let to: { name: string; email?: string | null; phone?: string | null; ghlContactId?: string | null };
  if (n.clientId) {
    const c = await db.client.findUnique({ where: { id: n.clientId } });
    if (!c) return { ok: false, error: "The client for this message no longer exists." };
    to = { name: c.name, email: c.email, phone: c.phone, ghlContactId: c.ghlContactId };
  } else {
    // Staff notices aren't tied to a client: send to the address it was addressed to.
    const email = (n.to ?? "").match(/[^\s/]+@[^\s/]+/)?.[0] ?? null;
    if (!email) return { ok: false, error: "There's no address on this message to resend to." };
    to = { name: "", email };
  }

  const key = `resend:${n.id}:${randomUUID()}`;
  const r = await sendNotice({
    key,
    kind: n.kind,
    clientId: n.clientId ?? undefined,
    to,
    email: n.subject && n.bodyHtml ? { subject: n.subject, html: n.bodyHtml } : undefined,
    sms: n.smsText ?? undefined,
  });
  const row = await db.notification.findUnique({ where: { key }, select: { to: true, error: true } });
  await writeAudit({ actorId: actor.id, action: "notice_resent", entity: "Notification", entityId: n.id, after: { result: r, key } });
  if (r !== "SENT") {
    return { ok: false, error: r === "SKIPPED" ? `Not sent${row?.error ? `: ${row.error}` : "."}` : `Sending failed${row?.error ? `: ${row.error}` : "."}` };
  }
  return { ok: true, sentTo: row?.to ?? "" };
}

/** Owners / Super Admin: resend several not-sent or failed messages at once (the ones on screen). Stops at 60 per press. */
export async function resendNoticesBulk(ids: string[]): Promise<{ ok: boolean; error?: string; sent: number; failed: number; left: number }> {
  const todo = [...new Set(ids)].slice(0, 60);
  let sent = 0;
  let failed = 0;
  let firstError: string | undefined;
  for (const id of todo) {
    const r = await resendFailedNotice(id);
    if (r.ok) sent++;
    else if (!/already resent/.test(r.error)) {
      failed++;
      firstError ??= r.error;
      // Notices still off, or the portal isn't allowed to resend: stop instead of failing every row the same way.
      if (/aren't turned on|Only Owners/.test(r.error)) break;
    }
  }
  return { ok: failed === 0, error: firstError, sent, failed, left: Math.max(0, new Set(ids).size - todo.length) };
}
