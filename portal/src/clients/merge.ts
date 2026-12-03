import { db } from "@/lib/db";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { refreshClientStatus } from "@/stripe/clientStatusSync";
import type { ActionResult } from "@/billing/discounts";

/**
 * Owners / Super Admin: two client records that are really one business (e.g. an ACE client and the Stripe
 * subscription the same business later set up on its own). Everything on the duplicate moves onto the client being
 * kept (invoices, subscriptions, commission lines, notes, discounts, onboarding, ACE slot, notices) and the duplicate
 * record is removed. Stripe is not changed. Empty fields on the kept client are filled from the duplicate.
 */
export async function mergeClients(keepId: string, duplicateId: string): Promise<ActionResult<{ invoices: number; subscriptions: number }>> {
  let actor;
  try {
    actor = await requirePermission("ace.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "Only Owners and the Super Admin can merge clients." };
    throw e;
  }
  if (keepId === duplicateId) return { ok: false, error: "Pick a different client to merge in." };
  const [keep, dup] = await Promise.all([
    db.client.findUnique({ where: { id: keepId }, include: { onboarding: true } }),
    db.client.findUnique({ where: { id: duplicateId }, include: { onboarding: true } }),
  ]);
  if (!keep || !dup) return { ok: false, error: "Client not found. Refresh and try again." };
  if (keep.onboarding && dup.onboarding) return { ok: false, error: "Both clients have their own onboarding record, so they can't be merged automatically." };
  if (keep.aceSlotId && dup.aceSlotId) return { ok: false, error: "Both clients hold an ACE slot, so they can't be merged automatically." };
  const keepHasSub = Boolean(keep.stripeSubscriptionId);
  const dupHasSub = Boolean(dup.stripeSubscriptionId);
  if (keep.stripeCustomerId && dup.stripeCustomerId && keep.stripeCustomerId !== dup.stripeCustomerId) {
    // The customer that holds the live subscription wins when the other side has none of its own.
    if (keepHasSub || !dupHasSub) return { ok: false, error: "These two clients are different customers in Stripe, so they can't be merged." };
  }

  const result = await db.$transaction(async (tx) => {
    // The duplicate's main subscription: release the unique link first.
    const dupMain = dup.stripeSubscriptionId;
    if (dupMain) await tx.client.update({ where: { id: dup.id }, data: { stripeSubscriptionId: null } });

    const movedSubs = await tx.clientSubscription.updateMany({ where: { clientId: dup.id }, data: { clientId: keep.id } });
    let subscriptions = movedSubs.count;
    if (dupMain && keepHasSub) {
      // Both had a main package: the duplicate's becomes one of the kept client's extra packages.
      const exists = await tx.clientSubscription.findUnique({ where: { stripeSubscriptionId: dupMain } });
      if (!exists) {
        await tx.clientSubscription.create({
          data: { clientId: keep.id, stripeSubscriptionId: dupMain, packageId: dup.packageId, commissionMonthsBeforePortal: dup.commissionMonthsBeforePortal, status: dup.subscriptionStatus, endedAt: dup.endedAt },
        });
        subscriptions++;
      }
    }

    const invoices = await tx.invoice.updateMany({ where: { clientId: dup.id }, data: { clientId: keep.id } });
    await tx.discount.updateMany({ where: { clientId: dup.id }, data: { clientId: keep.id } });
    await tx.commissionEntry.updateMany({ where: { clientId: dup.id }, data: { clientId: keep.id } });
    await tx.priceChangeMove.updateMany({ where: { clientId: dup.id }, data: { clientId: keep.id } });
    await tx.notification.updateMany({ where: { clientId: dup.id }, data: { clientId: keep.id } });
    await tx.clientNote.updateMany({ where: { clientId: dup.id }, data: { clientId: keep.id } });
    if (dup.onboarding) await tx.onboarding.update({ where: { id: dup.onboarding.id }, data: { clientId: keep.id } });
    await tx.aceSlot.updateMany({ where: { clientId: dup.id }, data: { clientId: keep.id } });

    // Commission splits are versioned per client: the kept client's own split wins; otherwise the duplicate's carries over.
    const keepShares = await tx.commissionShare.count({ where: { clientId: keep.id } });
    if (keepShares > 0) await tx.commissionShare.deleteMany({ where: { clientId: dup.id } });
    else await tx.commissionShare.updateMany({ where: { clientId: dup.id }, data: { clientId: keep.id } });

    const takeSub = !keepHasSub && dupHasSub;
    await tx.client.update({
      where: { id: keep.id },
      data: {
        companyName: keep.companyName ?? dup.companyName,
        email: keep.email ?? dup.email,
        phone: keep.phone ?? dup.phone,
        billingState: keep.billingState ?? dup.billingState,
        ghlContactId: keep.ghlContactId ?? dup.ghlContactId,
        startedAt: keep.startedAt && dup.startedAt ? (keep.startedAt < dup.startedAt ? keep.startedAt : dup.startedAt) : (keep.startedAt ?? dup.startedAt),
        aceSlotId: keep.aceSlotId ?? dup.aceSlotId,
        acePrepaidUntil: keep.acePrepaidUntil ?? dup.acePrepaidUntil,
        ...(takeSub
          ? {
              stripeCustomerId: dup.stripeCustomerId ?? keep.stripeCustomerId,
              stripeSubscriptionId: dupMain,
              subscriptionStatus: dup.subscriptionStatus,
              packageId: dup.packageId ?? keep.packageId,
              commissionMonthsBeforePortal: dup.commissionMonthsBeforePortal,
              defaultPaymentFunding: dup.defaultPaymentFunding ?? keep.defaultPaymentFunding,
              // A live subscription means the business is still with us: an ACE client who was undecided or marked
              // ending is now continuing.
              endedAt: dup.endedAt,
              ...(keep.type === "ACE" && !dup.endedAt ? { continuationDecision: "CONTINUING", continuationBy: keep.continuationBy ?? "OWNER" } : {}),
            }
          : { stripeCustomerId: keep.stripeCustomerId ?? dup.stripeCustomerId, packageId: keep.packageId ?? dup.packageId }),
        paysOutsideStripe: keep.paysOutsideStripe || dup.paysOutsideStripe,
        outsidePaymentMethod: keep.outsidePaymentMethod ?? dup.outsidePaymentMethod,
      },
    });
    await tx.client.delete({ where: { id: dup.id } });
    return { invoices: invoices.count, subscriptions };
  });

  await writeAudit({
    actorId: actor.id,
    action: "clients_merged",
    entity: "Client",
    entityId: keep.id,
    before: { duplicate: { id: dup.id, name: dup.name, companyName: dup.companyName, email: dup.email, type: dup.type, stripeSubscriptionId: dup.stripeSubscriptionId } },
    after: result,
  });
  await refreshClientStatus(keep.id);
  return { ok: true, ...result };
}

/** Clients that could be the duplicate of this one, likeliest first (same email, same Stripe customer, or a similar name). */
export async function mergeCandidates(clientId: string) {
  await requirePermission("ace.manage");
  const me = await db.client.findUnique({ where: { id: clientId } });
  if (!me) return [];
  const all = await db.client.findMany({ where: { id: { not: clientId } }, orderBy: { name: "asc" } });
  const norm = (s: string | null) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const mine = [norm(me.name), norm(me.companyName)].filter(Boolean);
  const score = (c: (typeof all)[number]) => {
    let s = 0;
    if (me.email && c.email && me.email.toLowerCase() === c.email.toLowerCase()) s += 4;
    if (me.stripeCustomerId && c.stripeCustomerId === me.stripeCustomerId) s += 3;
    const theirs = [norm(c.name), norm(c.companyName)].filter(Boolean);
    if (mine.some((a) => theirs.some((b) => a === b || a.includes(b) || b.includes(a)))) s += 2;
    return s;
  };
  return all
    .map((c) => ({ c, s: score(c) }))
    .sort((a, b) => b.s - a.s || a.c.name.localeCompare(b.c.name))
    .map(({ c, s }) => ({
      id: c.id,
      label: `${c.companyName ? `${c.companyName} — ` : ""}${c.name}${c.email ? ` (${c.email})` : ""} · ${c.type === "ACE" ? "ACE" : "Direct"}${c.stripeSubscriptionId ? " · has a subscription" : ""}`,
      likely: s >= 2,
    }));
}
