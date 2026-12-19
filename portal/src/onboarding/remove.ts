import { db } from "@/lib/db";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import type { ActionResult } from "@/billing/discounts";

/**
 * Owners and the Super Admin: removes a client from the onboarding pipeline who never paid and was never billed
 * (a test, or someone who changed their mind). Refused as soon as money, a subscription, commission or an ACE slot
 * exists, so no real client record can be deleted by accident. The audit log keeps who removed it.
 */
export async function removeUnpaidOnboarding(onboardingId: string): Promise<ActionResult> {
  let actor;
  try {
    actor = await requirePermission("discounts.apply");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "Only Owners can remove a client from the pipeline." };
    throw e;
  }
  const o = await db.onboarding.findUnique({ where: { id: onboardingId }, include: { client: true } });
  if (!o) return { ok: false, error: "That onboarding was not found." };
  const c = o.client;
  if (o.feePaidAt || o.stripeSubscriptionId || o.completedAt) return { ok: false, error: "This client already paid or finished onboarding, so it can't be removed here." };
  const [subs, invoices, entries, shares, slots, agreements, receipts, moves] = await Promise.all([
    db.clientSubscription.count({ where: { clientId: c.id } }),
    db.invoice.count({ where: { clientId: c.id } }),
    db.commissionEntry.count({ where: { clientId: c.id } }),
    db.commissionShare.count({ where: { clientId: c.id } }),
    db.aceSlot.count({ where: { clientId: c.id } }),
    db.continuationAgreement.count({ where: { clientId: c.id } }),
    db.receipt.count({ where: { clientId: c.id } }),
    db.priceChangeMove.count({ where: { clientId: c.id } }),
  ]);
  if (subs + invoices + entries + shares + slots + agreements + receipts + moves > 0) {
    return { ok: false, error: "This client already has billing, commission or ACE records, so it can't be removed here." };
  }
  await db.$transaction(async (tx) => {
    await tx.notification.deleteMany({ where: { clientId: c.id } });
    await tx.clientNote.deleteMany({ where: { clientId: c.id } });
    await tx.discount.deleteMany({ where: { clientId: c.id } });
    await tx.onboarding.delete({ where: { id: o.id } });
    await tx.client.delete({ where: { id: c.id } });
  });
  await writeAudit({ actorId: actor.id, action: "onboarding_removed", entity: "Client", entityId: c.id, before: { name: c.name, companyName: c.companyName, email: c.email, type: c.type } });
  return { ok: true };
}
