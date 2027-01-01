import type { Offboarding } from "@prisma/client";
import { db } from "@/lib/db";
import { writeAudit } from "@/audit/log";
import type { ActionResult } from "@/billing/discounts";
import type Stripe from "stripe";
import { keepSubscriptionNow } from "@/billing/cancel";
import { allDone, currentStage, isItemId, parseChecks, REFUND_CHOICES, type Checks, type RefundChoice } from "@/domain/offboarding";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const dayOrNull = (s: string): Date | null | "bad" => (!s ? null : DAY.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`)) ? new Date(`${s}T12:00:00Z`) : "bad");

export type StartInput = { clientId: string; requestedOn: string; refund: string; refundNote?: string; lastServiceDate?: string; lastCloseMonth?: string; ownerUserId?: string };

/** Step 1: the client asked to cancel. Records the day, and whether they get a refund (the refund itself is made on the client page). */
export async function startOffboarding(i: StartInput, actorId: string | null): Promise<ActionResult> {
  const client = await db.client.findUnique({ where: { id: i.clientId } });
  if (!client) return { ok: false, error: "Client not found." };
  if (!(REFUND_CHOICES as readonly string[]).includes(i.refund)) return { ok: false, error: "Choose with refund or no refund." };
  const requestedAt = dayOrNull(i.requestedOn);
  if (!requestedAt || requestedAt === "bad") return { ok: false, error: "Enter the day the client asked to cancel." };
  if (requestedAt.getTime() > Date.now() + 36 * 3600_000) return { ok: false, error: "The request day can't be in the future." };
  const last = dayOrNull(i.lastServiceDate ?? "");
  if (last === "bad") return { ok: false, error: "Enter the last service date as a day, or leave it empty." };
  const month = (i.lastCloseMonth ?? "").trim();
  if (month && !MONTH.test(month)) return { ok: false, error: "Enter the last month to close as a month, or leave it empty." };
  if (await db.offboarding.findFirst({ where: { clientId: client.id, completedAt: null, withdrawnAt: null } })) return { ok: false, error: "This client already has an offboarding in progress." };
  const owner = i.ownerUserId ? await db.user.findUnique({ where: { id: i.ownerUserId } }) : null;
  const row = await db.offboarding.create({
    data: {
      clientId: client.id, requestedAt, refund: i.refund as RefundChoice, refundNote: (i.refundNote ?? "").trim() || null,
      lastServiceDate: last, lastCloseMonth: month || null, ownerUserId: owner?.id ?? null, createdById: actorId,
    },
  });
  await writeAudit({ actorId, action: "offboarding_started", entity: "Offboarding", entityId: row.id, after: { clientId: client.id, refund: row.refund } });
  return { ok: true };
}

/** Ticks (or unticks) one checklist item. The offboarding completes when every item is ticked, and reopens if one is unticked. */
export async function setCheck(offboardingId: string, item: string, on: boolean, actorId: string | null, now: Date = new Date()): Promise<ActionResult> {
  if (!isItemId(item)) return { ok: false, error: "Unknown checklist item." };
  const row = await db.offboarding.findUnique({ where: { id: offboardingId } });
  if (!row || row.withdrawnAt) return { ok: false, error: "This offboarding isn't active." };
  const checks: Checks = parseChecks(row.checks);
  if (on) checks[item] = { at: now.toISOString(), by: actorId };
  else delete checks[item];
  await db.offboarding.update({ where: { id: row.id }, data: { checks, completedAt: allDone(checks) ? row.completedAt ?? now : null } });
  await writeAudit({ actorId, action: on ? "offboarding_item_done" : "offboarding_item_undone", entity: "Offboarding", entityId: row.id, after: { item } });
  return { ok: true };
}

export async function updateDetails(offboardingId: string, d: { lastServiceDate: string; lastCloseMonth: string; ownerUserId: string; notes: string }, actorId: string | null): Promise<ActionResult> {
  const row = await db.offboarding.findUnique({ where: { id: offboardingId } });
  if (!row) return { ok: false, error: "Offboarding not found." };
  const last = dayOrNull(d.lastServiceDate.trim());
  if (last === "bad") return { ok: false, error: "Enter the last service date as a day, or leave it empty." };
  const month = d.lastCloseMonth.trim();
  if (month && !MONTH.test(month)) return { ok: false, error: "Enter the last month to close as a month, or leave it empty." };
  const owner = d.ownerUserId ? await db.user.findUnique({ where: { id: d.ownerUserId } }) : null;
  await db.offboarding.update({ where: { id: row.id }, data: { lastServiceDate: last, lastCloseMonth: month || null, ownerUserId: owner?.id ?? null, notes: d.notes.trim() || null } });
  await writeAudit({ actorId, action: "offboarding_updated", entity: "Offboarding", entityId: row.id });
  return { ok: true };
}

/**
 * The client decided to stay: calls the offboarding off (kept for the record, no longer listed as in progress) and takes back
 * any cancellation still scheduled for the end of the period. A subscription that was already cancelled immediately can't be
 * taken back here (`ended` counts them): restart it from the client page.
 */
export async function withdrawOffboarding(offboardingId: string, actorId: string | null, now: Date = new Date(), stripe?: Stripe): Promise<ActionResult<{ kept: number; ended: number }>> {
  const row = await db.offboarding.findUnique({ where: { id: offboardingId } });
  if (!row || row.completedAt || row.withdrawnAt) return { ok: false, error: "This offboarding can't be called off." };
  const subs = await db.clientSubscription.findMany({ where: { clientId: row.clientId, cancelRequestedAt: { not: null } } });
  let kept = 0;
  let ended = 0;
  for (const sub of subs) {
    if (sub.endedAt) { ended++; continue; }
    if (!sub.cancelAt) continue;
    const r = await keepSubscriptionNow(row.clientId, sub.stripeSubscriptionId, actorId, ...(stripe ? [stripe] : []));
    if (!r.ok) return { ok: false, error: `Stripe couldn't take back the cancellation, so the offboarding was not called off: ${r.error}` };
    await db.clientSubscription.update({ where: { id: sub.id }, data: { cancelRequestedAt: null } });
    kept++;
  }
  await db.offboarding.update({ where: { id: row.id }, data: { withdrawnAt: now } });
  await writeAudit({ actorId, action: "offboarding_withdrawn", entity: "Offboarding", entityId: row.id, after: { kept, ended } });
  return { ok: true, kept, ended };
}

export type OffboardingRow = Offboarding & { clientName: string; contactName: string | null; email: string | null; checks: Checks; stage: ReturnType<typeof currentStage> };

/** Staff view: offboardings in progress (oldest request first), and those finished or called off in the last 30 days. */
export async function listOffboardings(now: Date = new Date()): Promise<{ active: OffboardingRow[]; recent: OffboardingRow[] }> {
  const since = new Date(now.getTime() - 30 * 86400_000);
  const rows = await db.offboarding.findMany({
    where: { OR: [{ completedAt: null, withdrawnAt: null }, { completedAt: { gte: since } }, { withdrawnAt: { gte: since } }] },
    include: { client: true },
    orderBy: { requestedAt: "asc" },
  });
  const shape = (r: (typeof rows)[number]): OffboardingRow => {
    const { client, ...o } = r;
    const checks = parseChecks(o.checks);
    return { ...o, checks, clientName: client.companyName || client.name, contactName: client.companyName ? client.name : null, email: client.email, stage: currentStage(checks) };
  };
  const all = rows.map(shape);
  return { active: all.filter((r) => !r.completedAt && !r.withdrawnAt), recent: all.filter((r) => r.completedAt || r.withdrawnAt) };
}
