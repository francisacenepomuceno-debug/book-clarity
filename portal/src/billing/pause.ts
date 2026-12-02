import type Stripe from "stripe";
import { subscriptionsOf } from "@/clients/subscriptions";
import { db } from "@/lib/db";
import { getStripe } from "@/stripe/client";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { refreshClientStatus } from "@/stripe/clientStatusSync";
import type { ActionResult } from "@/billing/discounts";

const PAUSED_META = "bc_paused";

async function liveSubscriptionIds(clientId: string): Promise<string[]> {
  const c = await db.client.findUniqueOrThrow({ where: { id: clientId } });
  const live = (await subscriptionsOf(c)).filter((s) => !s.endedAt).map((s) => s.subscriptionId);
  return live.length ? live : c.stripeSubscriptionId ? [c.stripeSubscriptionId] : [];
}

/**
 * Pauses a client by hand: Stripe stops billing every package they pay for (bills that would have gone out during the
 * pause are voided, no late fees), they stop getting payment reminders, and no commission is expected from them.
 */
export async function pauseClientNow(clientId: string, actorId: string | null, note: string, stripe: Stripe = getStripe()): Promise<ActionResult> {
  const c = await db.client.findUnique({ where: { id: clientId } });
  if (!c) return { ok: false, error: "Client not found." };
  if (c.endedAt && c.endedAt <= new Date()) return { ok: false, error: "This client has ended." };
  if (c.pausedAt) return { ok: false, error: "This client is already paused." };
  if (c.suspendedAt) return { ok: false, error: "This client is suspended for non-payment. Resume them first." };
  const ids = await liveSubscriptionIds(clientId);
  if (!ids.length) return { ok: false, error: "This client has no active Stripe subscription to pause." };
  try {
    for (const id of ids) {
      await stripe.subscriptions.update(id, { pause_collection: { behavior: "void" }, metadata: { [PAUSED_META]: "1" } }, { idempotencyKey: `bc-pause-${id}-${Date.now() - (Date.now() % 60_000)}` });
    }
  } catch (e) {
    return { ok: false, error: `Stripe couldn't pause the subscription: ${(e as Error).message}` };
  }
  const trimmed = note.trim().slice(0, 300) || null;
  await db.client.update({ where: { id: clientId }, data: { pausedAt: new Date(), pausedNote: trimmed } });
  await writeAudit({ actorId, action: "client_paused", entity: "Client", entityId: clientId, after: { note: trimmed, subscriptions: ids } });
  await refreshClientStatus(clientId);
  return { ok: true };
}

/** Ends a pause: Stripe bills again from the next cycle, and the client counts for reminders and commission again. */
export async function resumePausedClientNow(clientId: string, actorId: string | null, stripe: Stripe = getStripe()): Promise<ActionResult> {
  const c = await db.client.findUnique({ where: { id: clientId } });
  if (!c?.pausedAt) return { ok: false, error: "This client isn't paused." };
  const ids = await liveSubscriptionIds(clientId);
  try {
    for (const id of ids) await stripe.subscriptions.update(id, { pause_collection: "", metadata: { [PAUSED_META]: "" } });
  } catch (e) {
    return { ok: false, error: `Stripe couldn't resume the subscription: ${(e as Error).message}` };
  }
  await db.client.update({ where: { id: clientId }, data: { pausedAt: null, pausedNote: null } });
  await writeAudit({ actorId, action: "client_unpaused", entity: "Client", entityId: clientId, before: { pausedAt: c.pausedAt, note: c.pausedNote } });
  await refreshClientStatus(clientId);
  return { ok: true };
}

const FORBIDDEN = { ok: false as const, error: "Only the Super Admin and Owners can pause or resume a client." };

export async function pauseClient(clientId: string, note: string): Promise<ActionResult> {
  try {
    const actor = await requirePermission("clients.pause");
    return await pauseClientNow(clientId, actor.id, note);
  } catch (e) {
    if (e instanceof ForbiddenError) return FORBIDDEN;
    throw e;
  }
}

export async function resumePausedClient(clientId: string): Promise<ActionResult> {
  try {
    const actor = await requirePermission("clients.pause");
    return await resumePausedClientNow(clientId, actor.id);
  } catch (e) {
    if (e instanceof ForbiddenError) return FORBIDDEN;
    throw e;
  }
}
