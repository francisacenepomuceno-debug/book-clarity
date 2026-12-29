import { writeAudit } from "@/audit/log";
import { db } from "@/lib/db";
import type { ActionResult } from "@/billing/discounts";

/** What staff say a row on the bi-weekly report's cancelled table really is. */
export const CANCEL_KINDS = ["CANCELLED", "PAUSE", "MERGE", "DISCOUNT", "PRICE"] as const;
export type CancelKind = (typeof CANCEL_KINDS)[number];
export const CANCEL_KIND_LABELS: Record<CancelKind, string> = {
  CANCELLED: "Cancelled (as Stripe shows)",
  PAUSE: "Paused (not cancelled)",
  MERGE: "Account merge (not leaving)",
  DISCOUNT: "Discount ending (staying)",
  PRICE: "Price change (not leaving): hide from this table",
};
/** PRICE rows (an old subscription replaced by a new price) are not listed as cancelled at all. */
export const HIDDEN: ReadonlySet<string> = new Set(["PRICE"]);
/** Kinds where the client is not leaving: they stay out of the forecast's "not billing" and the active table's "Ends" note. */
export const STAYING: ReadonlySet<string> = new Set(["MERGE", "DISCOUNT", "PRICE"]);

export type CancelNoteInput = { subscriptionId: string; /** YYYY-MM-DD, or empty to go back to Stripe's date. */ requestedOn: string; kind: string; note: string };

/**
 * Records what really happened for a cancelled (or set-to-end) subscription: the day the client asked, what kind of
 * row it is, and a note. Only changes the portal's records (never Stripe); the bi-weekly report reads them.
 */
export async function saveCancelNote(i: CancelNoteInput, actorId: string | null): Promise<ActionResult> {
  if (!(CANCEL_KINDS as readonly string[]).includes(i.kind)) return { ok: false, error: "Choose what this row is." };
  const day = i.requestedOn.trim();
  let requestedAt: Date | null = null;
  if (day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T12:00:00Z`))) return { ok: false, error: "Enter the request date as a real date." };
    requestedAt = new Date(`${day}T12:00:00Z`);
    if (requestedAt.getTime() > Date.now() + 86400_000) return { ok: false, error: "The request date can't be in the future." };
  }
  const note = i.note.trim().slice(0, 300);
  const sub = await db.clientSubscription.findUnique({ where: { stripeSubscriptionId: i.subscriptionId } });
  if (!sub) return { ok: false, error: "Subscription not found." };
  await db.clientSubscription.update({ where: { id: sub.id }, data: { cancelRequestedAt: requestedAt, cancelKind: i.kind === "CANCELLED" ? null : i.kind, cancelReason: note || null } });
  await writeAudit({ actorId, action: "cancel_note_saved", entity: "Client", entityId: sub.clientId, before: { requestedAt: sub.cancelRequestedAt, kind: sub.cancelKind, note: sub.cancelReason }, after: { subscriptionId: i.subscriptionId, requestedAt, kind: i.kind, note } });
  return { ok: true };
}
