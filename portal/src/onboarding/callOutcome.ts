import { db } from "@/lib/db";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import type { ActionResult } from "@/billing/discounts";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { onboardingLink } from "@/onboarding/start";
import { completeIfReady } from "@/onboarding/finish";
import { nextStep } from "@/domain/onboarding";
import { refreshClientStatus } from "@/stripe/clientStatusSync";

async function confirmer() {
  try {
    return { actor: await requirePermission("onboarding.confirm") };
  } catch (e) {
    if (e instanceof ForbiddenError) return { error: "Only the Super Admin, Owners and Admins can confirm onboarding calls." };
    throw e;
  }
}

async function loadHeldStep(onboardingId: string, now: Date) {
  const o = await db.onboarding.findUnique({ where: { id: onboardingId }, include: { client: true } });
  if (!o) return { error: "Onboarding not found." } as const;
  if (o.client.endedAt) return { error: "This client has ended." } as const;
  if (!o.callBookedAt || o.callHeldAt || o.completedAt) return { error: "This onboarding isn't waiting for a call confirmation." } as const;
  if (o.callStartsAt && o.callStartsAt.getTime() > now.getTime()) return { error: "The onboarding call hasn't happened yet." } as const;
  return { o } as const;
}

/** Staff (Admin, Owner, Super Admin): the onboarding call took place. Finishes onboarding once QuickBooks is also done. */
export async function confirmCallHeld(onboardingId: string, now: Date = new Date()): Promise<ActionResult> {
  const a = await confirmer();
  if ("error" in a) return { ok: false, error: a.error! };
  const l = await loadHeldStep(onboardingId, now);
  if ("error" in l) return { ok: false, error: l.error! };
  const r = await db.onboarding.updateMany({ where: { id: l.o.id, callHeldAt: null }, data: { callHeldAt: now, callHeldById: a.actor.id, lastProgressAt: now } });
  if (r.count !== 1) return { ok: false, error: "This call is already confirmed." };
  await writeAudit({ actorId: a.actor.id, action: "onboarding_call_held", entity: "Onboarding", entityId: l.o.id, after: { callStartsAt: l.o.callStartsAt } });
  await completeIfReady(l.o.id, now);
  return { ok: true };
}

/**
 * Staff (Admin, Owner, Super Admin): the client didn't show up, or the call didn't go through. The booking is dropped
 * (their GHL appointment is remembered and ignored), so they're back at "Booking the onboarding call", and they're
 * emailed and texted a reschedule link right away.
 * Works while nobody has confirmed the call took place: at the confirmation step, with no booking recorded yet, or for a
 * client already marked Done without a confirmation (finished by hand, or onboarded before that step existed), who is
 * then reopened until the new call is held.
 */
export async function markCallNoShow(onboardingId: string, now: Date = new Date()): Promise<ActionResult<{ noticeSent: boolean }>> {
  const a = await confirmer();
  if ("error" in a) return { ok: false, error: a.error! };
  const o = await db.onboarding.findUnique({ where: { id: onboardingId }, include: { client: true } });
  if (!o) return { ok: false, error: "Onboarding not found." };
  if (o.client.endedAt) return { ok: false, error: "This client has ended." };
  if (o.callHeldById) return { ok: false, error: "Someone already confirmed this call took place." };
  const step = nextStep(o, o.client.type);
  const reopening = !!o.completedAt;
  if (!reopening && step !== "held" && step !== "call") return { ok: false, error: "This onboarding hasn't reached the onboarding call yet." };
  if (o.callStartsAt && o.callStartsAt.getTime() > now.getTime()) return { ok: false, error: "The onboarding call hasn't happened yet." };
  const count = o.noShowCount + 1;
  const r = await db.onboarding.updateMany({
    where: { id: o.id, callHeldById: null, completedAt: o.completedAt },
    data: {
      callBookedAt: null, callStartsAt: null, callStatus: null, callEventId: null,
      callHeldAt: null, ...(reopening ? { completedAt: null } : {}),
      noShowCount: count, noShowEventIds: o.callEventId ? [...o.noShowEventIds, o.callEventId] : o.noShowEventIds,
      lastProgressAt: now,
    },
  });
  if (r.count !== 1) return { ok: false, error: "This call was already handled." };
  await writeAudit({ actorId: a.actor.id, action: "onboarding_call_no_show", entity: "Onboarding", entityId: o.id, after: { count, callStartsAt: o.callStartsAt, reopened: reopening } });
  if (reopening) await refreshClientStatus(o.clientId, now);
  const t = templates.onboardingNoShow({ name: o.client.name, bookUrl: onboardingLink(o.id) });
  const sent = await sendNotice({ key: `onboarding-noshow:${o.id}:${count}`, kind: "onboarding-noshow", clientId: o.clientId, to: { name: o.client.name, email: o.client.email, phone: o.client.phone, ghlContactId: o.client.ghlContactId }, email: t, sms: t.sms });
  return { ok: true, noticeSent: sent === "SENT" };
}

/**
 * Staff (Admin, Owner, Super Admin): records that the onboarding call took place for a client who is already Done but
 * was never confirmed through the portal (finished by hand, or onboarded before the confirmation step existed).
 * The portal cannot check the call itself, so this takes the staff member's word; the audit log keeps who said so.
 */
export async function recordCallHeldAfterTheFact(onboardingId: string, now: Date = new Date()): Promise<ActionResult> {
  const a = await confirmer();
  if ("error" in a) return { ok: false, error: a.error! };
  const o = await db.onboarding.findUnique({ where: { id: onboardingId }, include: { client: true } });
  if (!o) return { ok: false, error: "Onboarding not found." };
  if (!o.completedAt) return { ok: false, error: "This onboarding isn't finished yet: use the call confirmation step in the pipeline." };
  if (o.callHeldById) return { ok: false, error: "Someone already confirmed this call." };
  const r = await db.onboarding.updateMany({ where: { id: o.id, callHeldById: null, completedAt: { not: null } }, data: { callHeldAt: o.callHeldAt ?? now, callHeldById: a.actor.id } });
  if (r.count !== 1) return { ok: false, error: "Someone already confirmed this call." };
  await writeAudit({ actorId: a.actor.id, action: "onboarding_call_held", entity: "Onboarding", entityId: o.id, after: { recordedAfterTheFact: true, callStartsAt: o.callStartsAt, callStatus: o.callStatus } });
  return { ok: true };
}
