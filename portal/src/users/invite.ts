import { randomUUID } from "node:crypto";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { db } from "@/lib/db";
import { sendNotice, type SendResult } from "@/notify/send";
import { templates } from "@/notify/templates";
import { baseUrl } from "@/notify/payments";
import { ROLE_LABEL } from "@/users/roles";
import { provisionUser, type Provisioned } from "@/users/provision";

export type InviteResult = { ok: true; created: Provisioned; email: SendResult } | { ok: false; error: string };

/**
 * Super Admin: sends a portal user a fresh invite. Their password is reset to a new temporary one (the old one stops
 * working), the sign-in details are emailed, and the same details are returned so they can be shared another way if
 * the email isn't set up or doesn't arrive. Each press is its own notice, so it always sends (a notice key sends once).
 */
export async function resendInvite(userId: string): Promise<InviteResult> {
  let actor;
  try {
    actor = await requirePermission("users.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "You don't have permission to do that." };
    throw e;
  }
  if (userId === actor.id) return { ok: false, error: "You can't resend your own invite." };
  const u = await db.user.findUnique({ where: { id: userId } });
  if (!u) return { ok: false, error: "User not found." };
  try {
    const created = await provisionUser({ email: u.email, name: u.name, role: u.role }, { reset: true, actorId: actor.id });
    const m = templates.staffInvite({ name: u.name, email: u.email, password: created.password, loginUrl: `${baseUrl()}/login`, roleLabel: ROLE_LABEL[u.role] });
    const email = await sendNotice({ key: `user-invite:${u.id}:${randomUUID()}`, kind: "user_invite", to: { name: u.name, email: u.email }, email: { subject: m.subject, html: m.html } });
    return { ok: true, created, email };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
