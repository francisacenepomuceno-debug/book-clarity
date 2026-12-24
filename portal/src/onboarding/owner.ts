import { db } from "@/lib/db";
import { can, ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { nextStep, stepLabel } from "@/domain/onboarding";
import { STUCK_DAYS, daysSince } from "@/domain/pipeline";
import { getOnboardingSettings } from "@/settings/onboarding";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { baseUrl } from "@/notify/payments";
import type { ActionResult } from "@/billing/discounts";

const DAY = 86400_000;
/** At most this many clients are listed in one stuck alert; the rest are counted. */
const MAX_LISTED = 25;

/** The team member who looks after an onboarding: its own owner, else the default owner from Settings. Null = nobody to alert. */
async function resolveOwner(ownerUserId: string | null, defaultOwnerUserId: string) {
  const id = ownerUserId || defaultOwnerUserId;
  return id ? db.user.findUnique({ where: { id } }) : null;
}

/** Staff (anyone who can manage onboarding): choose who looks after this onboarding. Null clears it (the default owner then applies). */
export async function assignOnboardingOwner(onboardingId: string, userId: string | null): Promise<ActionResult> {
  let actor;
  try {
    actor = await requirePermission("onboarding.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "You don't have permission to do that." };
    throw e;
  }
  const o = await db.onboarding.findUnique({ where: { id: onboardingId } });
  if (!o) return { ok: false, error: "Onboarding not found." };
  if (o.completedAt) return { ok: false, error: "This onboarding is already finished." };
  if (userId) {
    const u = await db.user.findUnique({ where: { id: userId } });
    if (!u || !can(u.role, "onboarding.manage")) return { ok: false, error: "Choose a team member who can manage onboarding." };
  }
  await db.onboarding.update({ where: { id: onboardingId }, data: { ownerUserId: userId } });
  await writeAudit({ actorId: actor.id, action: "onboarding_owner_set", entity: "Onboarding", entityId: onboardingId, before: { ownerUserId: o.ownerUserId }, after: { ownerUserId: userId } });
  return { ok: true };
}

/**
 * Emails the onboarding's owner when the client submits the intake form. Sent once per onboarding, to the owner only
 * (the office inbox gets the full answers separately). Never throws: a failed alert must not break the client's submission.
 */
export async function notifyOwnerIntakeSubmitted(onboardingId: string): Promise<void> {
  try {
    const o = await db.onboarding.findUnique({ where: { id: onboardingId }, include: { client: true } });
    if (!o) return;
    const owner = await resolveOwner(o.ownerUserId, (await getOnboardingSettings()).defaultOwnerUserId);
    if (!owner) return;
    const t = templates.intakeSubmittedOwner({ ownerName: owner.name, clientName: o.client.companyName || o.client.name, url: `${baseUrl()}/clients/${o.client.stripeSubscriptionId ?? o.clientId}` });
    await sendNotice({ key: `intake-owner-staff:${o.id}`, kind: "intake-owner-staff", clientId: o.clientId, to: { name: owner.name, email: owner.email }, email: t });
  } catch (e) {
    console.warn("[onboarding] owner intake alert failed", e);
  }
}

/**
 * Daily: tells each owner which of their clients have gone quiet (no progress for STUCK_DAYS days). One email per
 * owner per day, listing only clients not already reported since they last moved; a client who makes progress and
 * stalls again is reported again. Clients nobody was added for (not started) are left out. Nothing is marked as
 * reported unless the email actually went out, so a day with notices off is not lost.
 */
export async function runOwnerStuckAlerts(now: Date = new Date()): Promise<{ owners: number; clients: number }> {
  const cutoff = new Date(now.getTime() - STUCK_DAYS * DAY);
  const rows = await db.onboarding.findMany({
    where: { completedAt: null, lastProgressAt: { lte: cutoff }, client: { endedAt: null } },
    include: { client: true },
    orderBy: { lastProgressAt: "asc" },
  });
  const { defaultOwnerUserId } = await getOnboardingSettings();
  const byOwner = new Map<string, { owner: { id: string; name: string; email: string }; items: { id: string; name: string; step: string; days: number; onUs: boolean }[] }>();
  for (const o of rows) {
    if (o.addedManually && !o.clientStartedAt) continue;
    if (o.stuckAlertedAt && o.stuckAlertedAt >= o.lastProgressAt) continue;
    const step = nextStep(o, o.client.type);
    if (step === "done") continue;
    const owner = await resolveOwner(o.ownerUserId, defaultOwnerUserId);
    if (!owner) continue;
    const g = byOwner.get(owner.id) ?? { owner, items: [] };
    g.items.push({
      id: o.id,
      name: o.client.companyName || o.client.name,
      step: stepLabel(step, o.onboardingFeeCents === 0),
      days: daysSince(o.lastProgressAt, now.getTime()),
      onUs: step === "held" || step === "quickbooks" || (!!o.signedAt && !o.countersignedAt),
    });
    byOwner.set(owner.id, g);
  }
  let owners = 0;
  let clients = 0;
  for (const g of byOwner.values()) {
    const t = templates.stuckClientsOwner({ ownerName: g.owner.name, items: g.items.slice(0, MAX_LISTED), more: Math.max(0, g.items.length - MAX_LISTED), url: `${baseUrl()}/onboarding?show=stuck` });
    const r = await sendNotice({ key: `stuck-owner-staff:${g.owner.id}:${now.toISOString().slice(0, 10)}`, kind: "stuck-owner-staff", to: { name: g.owner.name, email: g.owner.email }, email: t });
    if (r !== "SENT") continue;
    await db.onboarding.updateMany({ where: { id: { in: g.items.map((i) => i.id) } }, data: { stuckAlertedAt: now } });
    owners++;
    clients += g.items.length;
  }
  return { owners, clients };
}
