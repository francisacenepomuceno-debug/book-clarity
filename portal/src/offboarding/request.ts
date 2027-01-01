import type Stripe from "stripe";
import { db } from "@/lib/db";
import { getStripe } from "@/stripe/client";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { cancelClientNow, type CancelWhen } from "@/billing/cancel";
import { subscriptionsOf } from "@/clients/subscriptions";
import { startOffboarding } from "@/offboarding/offboarding";
import { REFUND_CHOICES, REFUND_LABEL, type RefundChoice } from "@/domain/offboarding";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { baseUrl } from "@/notify/payments";
import { formatUsd } from "@/lib/money";
import { dayInTz, fmtDate } from "@/lib/format";
import { writeAudit } from "@/audit/log";
import type { ActionResult } from "@/billing/discounts";

export type RequestInput = { clientId: string; subscriptionId: string; requestedOn: string; refund: string; when: CancelWhen; reason: string; note: string };
export type RequestDone = { offboarding: boolean; scheduled: number; canceled: number; unpaidBills: number; notified: number };

/** Unpaid monthly bills on these subscriptions: how many, and how much is still owed. */
export async function unpaidBills(subscriptionIds: string[]): Promise<{ count: number; cents: number; dueAt: Date | null }> {
  const rows = await db.invoice.findMany({ where: { stripeSubscriptionId: { in: subscriptionIds }, kind: "SUBSCRIPTION", status: "open" }, orderBy: { dueAt: "asc" } });
  return { count: rows.length, cents: rows.reduce((n, r) => n + Math.max(0, r.totalCents - r.amountPaidCents), 0), dueAt: rows.find((r) => r.dueAt)?.dueAt ?? null };
}

/**
 * "Client asked to cancel": the one button. Cancels in Stripe (at the end of the current period by default, or now),
 * records the day they asked and the refund choice on the subscription (so the Bi-weekly report shows them), opens the
 * offboarding at step 1 when the client is leaving altogether, and emails the Owners, Super Admin and Admins.
 * Nothing is refunded here: "With refund" is a decision the team then carries out with "Refund in full".
 */
export async function requestCancellationNow(i: RequestInput, actorId: string | null, stripe: Stripe = getStripe(), now: Date = new Date()): Promise<ActionResult<RequestDone>> {
  if (!(REFUND_CHOICES as readonly string[]).includes(i.refund)) return { ok: false, error: "Choose with refund or no refund." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.requestedOn) || Number.isNaN(Date.parse(`${i.requestedOn}T12:00:00Z`))) return { ok: false, error: "Enter the day the client asked to cancel." };
  if (Date.parse(`${i.requestedOn}T12:00:00Z`) > now.getTime() + 36 * 3600_000) return { ok: false, error: "The request day can't be in the future." };
  const refund = i.refund as RefundChoice;

  const client = await db.client.findUnique({ where: { id: i.clientId } });
  if (!client) return { ok: false, error: "Client not found." };
  const before = (await subscriptionsOf(client)).filter((s) => !s.endedAt);
  const already = new Set((await db.clientSubscription.findMany({ where: { clientId: client.id, cancelAt: { not: null }, endedAt: null } })).map((r) => r.stripeSubscriptionId));
  const targetIds = i.subscriptionId === "all" ? before.map((s) => s.subscriptionId) : before.filter((s) => s.subscriptionId === i.subscriptionId).map((s) => s.subscriptionId);
  // Leaving altogether when nothing else stays active after this.
  const leaving = before.every((s) => targetIds.includes(s.subscriptionId) || already.has(s.subscriptionId));
  const unpaid = await unpaidBills(targetIds);

  const done = await cancelClientNow({ clientId: i.clientId, subscriptionId: i.subscriptionId, when: i.when, reason: i.reason, note: i.note }, actorId, stripe);
  if (!done.ok) return done;

  const refundText = `${REFUND_LABEL[refund]}`;
  const rows = await db.clientSubscription.findMany({ where: { stripeSubscriptionId: { in: targetIds } } });
  for (const r of rows) {
    await db.clientSubscription.update({ where: { id: r.id }, data: { cancelRequestedAt: new Date(`${i.requestedOn}T12:00:00Z`), cancelKind: null, cancelReason: `${r.cancelReason ?? i.reason} (${refundText})` } });
  }
  const endsAt = rows.map((r) => r.cancelAt ?? r.endedAt).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? now;
  const endsText = i.when === "now" ? "Cancelled immediately." : `Service ends ${fmtDate(endsAt)} (end of the current period).`;

  let created = false;
  let offboardingId: string | null = null;
  if (leaving) {
    const open = await db.offboarding.findFirst({ where: { clientId: client.id, completedAt: null, withdrawnAt: null } });
    if (open) offboardingId = open.id;
    else {
      const day = dayInTz(endsAt);
      const r = await startOffboarding({ clientId: client.id, requestedOn: i.requestedOn, refund, refundNote: i.note, lastServiceDate: day, lastCloseMonth: day.slice(0, 7) }, actorId);
      if (r.ok) {
        created = true;
        offboardingId = (await db.offboarding.findFirst({ where: { clientId: client.id, completedAt: null, withdrawnAt: null }, orderBy: { createdAt: "desc" } }))?.id ?? null;
      }
    }
  }
  await writeAudit({ actorId, action: "cancellation_requested", entity: "Client", entityId: client.id, after: { requestedOn: i.requestedOn, refund, when: i.when, reason: i.reason, offboardingId } });

  let notified = 0;
  if (created && offboardingId) {
    const actor = actorId ? await db.user.findUnique({ where: { id: actorId } }) : null;
    const people = await db.user.findMany({ where: { role: { in: ["OWNER", "SUPER_ADMIN", "ADMIN"] } }, select: { id: true, name: true, email: true } });
    const unpaidText = unpaid.count
      ? `${unpaid.count === 1 ? "There is an unpaid bill" : `There are ${unpaid.count} unpaid bills`} of ${formatUsd(unpaid.cents)}${unpaid.dueAt ? ` (due ${fmtDate(unpaid.dueAt)})` : ""}. ${i.when === "now" ? "It stays open: void it in Stripe if it should not be collected." : "It stays open and is still collected."}`
      : null;
    const t = templates.cancelRequested({
      clientName: client.companyName || client.name,
      requestedOn: fmtDate(new Date(`${i.requestedOn}T12:00:00Z`)),
      refund,
      reason: i.note.trim() ? `${i.reason}: ${i.note.trim()}` : i.reason,
      endsText,
      unpaidText,
      enteredBy: actor?.name ?? "a team member",
      offboardingUrl: `${baseUrl()}/offboarding`,
      clientUrl: `${baseUrl()}/clients/${client.stripeSubscriptionId ?? client.id}`,
    });
    for (const u of people) {
      const r = await sendNotice({ key: `cancel-requested-staff:${offboardingId}:${u.id}`, kind: "cancel_requested", clientId: client.id, to: { name: u.name, email: u.email }, email: { subject: t.subject, html: t.html }, sms: t.sms, staff: true });
      if (r === "SENT") notified++;
    }
  }
  return { ok: true, offboarding: leaving, scheduled: done.scheduled, canceled: done.canceled, unpaidBills: unpaid.count, notified };
}

export async function requestCancellation(i: RequestInput): Promise<ActionResult<RequestDone>> {
  try {
    const actor = await requirePermission("clients.cancel");
    return await requestCancellationNow(i, actor.id);
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "Only the Super Admin and Owners can cancel a subscription." };
    throw e;
  }
}
