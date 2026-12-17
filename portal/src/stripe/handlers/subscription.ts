import type Stripe from "stripe";
import { db } from "@/lib/db";
import { idOf } from "@/stripe/lines";
import { refreshClientStatus } from "@/stripe/clientStatusSync";
import { windowMonthsFor } from "@/domain/commission";
import { clientForStripe, ensureClientSubscription } from "@/clients/subscriptions";

/**
 * A client can have several subscriptions (one per package, each on its own billing day). Every one is recorded;
 * the client's status follows their main subscription. When the main one ends while another is still running,
 * that other one becomes the main subscription and the client stays active. The client ends only when all have.
 */
export async function onSubscriptionChanged(sub: Stripe.Subscription, deleted: boolean): Promise<void> {
  const client = await clientForStripe(idOf(sub.customer as string), sub.id);
  if (!client) return;
  const ended = deleted || sub.status === "canceled" || sub.status === "incomplete_expired";
  const endedAt = ended ? new Date((sub.ended_at ?? Math.floor(Date.now() / 1000)) * 1000) : null;

  const row = await ensureClientSubscription(client.id, sub.id);
  // A cancellation scheduled for the end of the paid period (from the portal or in Stripe) shows until it takes effect.
  const cancelAt = !ended && sub.cancel_at ? new Date(sub.cancel_at * 1000) : null;
  await db.clientSubscription.update({ where: { id: row.id }, data: { status: sub.status, endedAt, cancelAt, ...(!ended && !cancelAt ? { cancelReason: null, canceledById: null } : {}) } });

  const isMain = !client.stripeSubscriptionId || client.stripeSubscriptionId === sub.id;
  if (isMain && ended) {
    const next = await db.clientSubscription.findFirst({
      where: { clientId: client.id, endedAt: null, stripeSubscriptionId: { not: sub.id } },
      orderBy: { createdAt: "asc" },
    });
    if (next) {
      // Another package is still running: it becomes the main one and the client stays active.
      // The client's own commission terms (months already earned, window) belong to the main package, so they stay with
      // the package that ended and the new main package's own terms move up, unless both are the same package
      // (an ended subscription and its restart share one window).
      const sameAsEnded = !!row.packageId && row.packageId === next.packageId;
      await db.$transaction(async (tx) => {
        if (!sameAsEnded) {
          const c = await tx.client.findUniqueOrThrow({ where: { id: client.id } });
          await tx.clientSubscription.update({
            where: { id: row.id },
            data: { commissionMonthsBeforePortal: c.commissionMonthsBeforePortal, commissionWindowMonths: windowMonthsFor(c) },
          });
          await tx.clientSubscription.update({ where: { id: next.id }, data: { commissionMonthsBeforePortal: 0, commissionWindowMonths: null } });
          await tx.client.update({
            where: { id: client.id },
            data: { commissionMonthsBeforePortal: next.commissionMonthsBeforePortal, commissionWindowMonths: next.commissionWindowMonths },
          });
        }
        await tx.client.update({
          where: { id: client.id },
          data: { stripeSubscriptionId: next.stripeSubscriptionId, subscriptionStatus: next.status, endedAt: null, ...(next.packageId ? { packageId: next.packageId } : {}) },
        });
      });
      await refreshClientStatus(client.id);
      return;
    }
  }
  if (isMain) {
    await db.client.update({ where: { id: client.id }, data: { stripeSubscriptionId: sub.id, subscriptionStatus: sub.status, endedAt } });
  } else if (!ended && client.endedAt) {
    // A new package for a client whose earlier subscription had ended: they're a client again, on this one.
    await db.client.update({ where: { id: client.id }, data: { stripeSubscriptionId: sub.id, subscriptionStatus: sub.status, endedAt: null } });
  }
  // A pause set in Stripe directly (not the portal's non-payment suspension) shows up here too, and so does its end.
  if (isMain && !ended) {
    const stripePaused = !!sub.pause_collection && sub.metadata?.bc_suspended !== "1";
    const now = await db.client.findUnique({ where: { id: client.id }, select: { pausedAt: true, suspendedAt: true } });
    if (stripePaused && !now?.pausedAt && !now?.suspendedAt) await db.client.update({ where: { id: client.id }, data: { pausedAt: new Date() } });
    else if (!sub.pause_collection && now?.pausedAt) await db.client.update({ where: { id: client.id }, data: { pausedAt: null, pausedNote: null } });
  }
  await refreshClientStatus(client.id);
}
