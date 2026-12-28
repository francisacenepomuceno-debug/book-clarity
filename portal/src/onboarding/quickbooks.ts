import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import type { ActionResult } from "@/billing/discounts";
import { getOnboardingSettings } from "@/settings/onboarding";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { baseUrl } from "@/notify/payments";
import { onboardingLink, onboardingIdFromToken, onboardingLinkExpired } from "@/onboarding/start";
import { EXPIRED_LINK_MESSAGE } from "@/lib/links";
import { completeIfReady } from "@/onboarding/finish";

const DAY = 86400_000;
/** First reminder 3 days after the invite request, then every 3 days. */
export const QB_REMINDER_DAYS = 3;

const who = (c: { name: string; email: string | null; phone: string | null; ghlContactId: string | null }) => ({ name: c.name, email: c.email, phone: c.phone, ghlContactId: c.ghlContactId });

/** Pure: which QuickBooks reminder (1, 2, 3 …) is due, given how long ago the invite request went out; 0 if none yet. */
export function qbReminderDue(elapsedMs: number): number {
  return elapsedMs < QB_REMINDER_DAYS * DAY ? 0 : Math.floor(elapsedMs / (QB_REMINDER_DAYS * DAY));
}

/**
 * Once the onboarding call is booked: emails (and texts) the client to invite Book Clarity's QuickBooks account.
 * Sent once. Does nothing when no QuickBooks login email is set in Settings → Onboarding, or the step is already done.
 */
export async function sendQuickbooksInvite(onboardingId: string): Promise<"SENT" | "SKIPPED" | "NONE"> {
  const o = await db.onboarding.findUnique({ where: { id: onboardingId }, include: { client: true } });
  if (!o || o.quickbooksDoneAt || o.completedAt || o.client.endedAt) return "NONE";
  const { quickbooksInviteEmail } = await getOnboardingSettings();
  if (!quickbooksInviteEmail) return "NONE";
  const t = templates.onboardingQuickbooksInvite({ name: o.client.name, qbEmail: quickbooksInviteEmail, url: onboardingLink(o.id) });
  const r = await sendNotice({ key: `onboarding-qbo-invite:${o.id}`, kind: "onboarding-qbo-invite", clientId: o.clientId, to: who(o.client), email: t, sms: t.sms });
  if (r === "SENT") {
    await db.onboarding.updateMany({ where: { id: o.id, quickbooksInviteEmailedAt: null }, data: { quickbooksInviteEmailedAt: new Date() } });
    return "SENT";
  }
  return "SKIPPED";
}

/** Daily: reminds clients who were asked to invite us to QuickBooks and haven't said they did (every 3 days). */
export async function runQuickbooksReminders(now: Date = new Date()): Promise<number> {
  const { quickbooksInviteEmail } = await getOnboardingSettings();
  if (!quickbooksInviteEmail) return 0;
  const rows = await db.onboarding.findMany({
    where: { completedAt: null, quickbooksDoneAt: null, quickbooksInviteSentAt: null, quickbooksInviteEmailedAt: { not: null }, callBookedAt: { not: null }, client: { endedAt: null } },
    include: { client: true },
  });
  let sent = 0;
  for (const o of rows) {
    const n = qbReminderDue(now.getTime() - o.quickbooksInviteEmailedAt!.getTime());
    if (n < 1) continue;
    const t = templates.onboardingQuickbooksReminder({ name: o.client.name, qbEmail: quickbooksInviteEmail, url: onboardingLink(o.id) });
    const r = await sendNotice({ key: `onboarding-qbo-reminder:${o.id}:${n}`, kind: "onboarding-qbo-reminder", clientId: o.clientId, to: who(o.client), email: t, sms: t.sms });
    if (r === "SENT") sent++;
  }
  return sent;
}

/** Public (client's link): "I've sent the invite". Tells the office so someone accepts it in QuickBooks. */
export async function clientSentQuickbooksInvite(token: string, now: Date = new Date()): Promise<ActionResult> {
  const id = onboardingIdFromToken(token);
  if (!id && onboardingLinkExpired(token)) return { ok: false, error: EXPIRED_LINK_MESSAGE };
  const o = id ? await db.onboarding.findUnique({ where: { id }, include: { client: true } }) : null;
  if (!o || o.client.endedAt) return { ok: false, error: "This link isn't valid any more. Please contact Book Clarity." };
  if (!o.callBookedAt) return { ok: false, error: "Please book your onboarding call first." };
  if (o.quickbooksDoneAt) return { ok: true };
  const r = await db.onboarding.updateMany({ where: { id: o.id, quickbooksInviteSentAt: null }, data: { quickbooksInviteSentAt: now, lastProgressAt: now } });
  if (r.count === 1) {
    const s = await getOnboardingSettings();
    if (s.contractCopyEmail && s.quickbooksInviteEmail) {
      const t = templates.quickbooksInviteSentStaff({ clientName: o.client.companyName || o.client.name, qbEmail: s.quickbooksInviteEmail, url: `${baseUrl()}/onboarding` });
      await sendNotice({ key: `onboarding-qbo-sent-staff:${o.id}`, kind: "onboarding-qbo-sent-staff", clientId: o.clientId, to: { name: "Book Clarity", email: s.contractCopyEmail }, email: t });
    }
  }
  return { ok: true };
}

async function confirmer() {
  try {
    return { actor: await requirePermission("onboarding.confirm") };
  } catch (e) {
    if (e instanceof ForbiddenError) return { error: "Only the Super Admin, Owners and Admins can confirm onboarding steps." };
    throw e;
  }
}

/** Staff (Admin, Owner, Super Admin): the client's QuickBooks invite was accepted in QuickBooks (or the step is skipped). */
export async function resolveQuickbooks(onboardingId: string, kind: "ACCEPTED" | "SKIPPED", now: Date = new Date()): Promise<ActionResult> {
  const a = await confirmer();
  if ("error" in a) return { ok: false, error: a.error! };
  const o = await db.onboarding.findUnique({ where: { id: onboardingId }, include: { client: true } });
  if (!o) return { ok: false, error: "Onboarding not found." };
  if (o.client.endedAt) return { ok: false, error: "This client has ended." };
  if (!o.callBookedAt) return { ok: false, error: "The client hasn't booked their onboarding call yet." };
  // A client who onboarded before this step existed is marked LEGACY (done without a request): staff can still record the real outcome.
  const legacy = o.quickbooksDoneKind === "LEGACY";
  if (o.quickbooksDoneAt && !legacy) return { ok: false, error: "This step is already done." };
  const r = await db.onboarding.updateMany({ where: { id: o.id, OR: [{ quickbooksDoneAt: null }, { quickbooksDoneKind: "LEGACY" }] }, data: { quickbooksDoneAt: now, quickbooksDoneKind: kind, quickbooksDoneById: a.actor.id, lastProgressAt: now } });
  if (r.count !== 1) return { ok: false, error: "This step is already done." };
  await writeAudit({ actorId: a.actor.id, action: kind === "ACCEPTED" ? "onboarding_quickbooks_accepted" : "onboarding_quickbooks_skipped", entity: "Onboarding", entityId: o.id, after: { kind } });
  await completeIfReady(o.id, now);
  return { ok: true };
}

/**
 * Staff (Admin, Owner, Super Admin): emails and texts any client the QuickBooks accountant-invite request, outside
 * the onboarding pipeline (for example a client who onboarded before this step existed). Each click sends a new
 * message, so it doubles as a reminder. The client replies to the email once the invite is sent.
 */
export async function sendQuickbooksInviteToClient(clientId: string): Promise<ActionResult<{ sentTo: string }>> {
  const a = await confirmer();
  if ("error" in a) return { ok: false, error: a.error! };
  const c = await db.client.findUnique({ where: { id: clientId } });
  if (!c) return { ok: false, error: "Client not found." };
  if (c.endedAt) return { ok: false, error: "This client has ended." };
  if (!c.email && !c.phone) return { ok: false, error: "This client has no email or phone on file." };
  const { quickbooksInviteEmail } = await getOnboardingSettings();
  if (!quickbooksInviteEmail) return { ok: false, error: "Set the QuickBooks invite email first (Settings → Onboarding)." };
  const t = templates.quickbooksInviteRequest({ name: c.name, qbEmail: quickbooksInviteEmail });
  const r = await sendNotice({ key: `qbo-invite-request:${c.id}:${randomUUID()}`, kind: "qbo-invite-request", clientId: c.id, to: who(c), email: t, sms: t.sms });
  if (r !== "SENT") return { ok: false, error: r === "SKIPPED" ? "Not sent: Client notices is off or GHL isn't connected (Launch page). See the Notification log." : "The message could not be sent. See the Notification log." };
  // Remember the request on the client's onboarding (if any) so the Onboarding section can say it is waiting for the client.
  await db.onboarding.updateMany({ where: { clientId: c.id, quickbooksInviteEmailedAt: null }, data: { quickbooksInviteEmailedAt: new Date() } });
  await writeAudit({ actorId: a.actor.id, action: "quickbooks_invite_requested", entity: "Client", entityId: c.id, after: { to: [c.email, c.phone].filter(Boolean).join(" / ") } });
  return { ok: true, sentTo: [c.email, c.phone].filter(Boolean).join(" and ") };
}
