import { db } from "@/lib/db";
import { ForbiddenError, requirePermission, type SessionUser } from "@/auth/permissions";
import { cleanEmail, cleanWebsite, normalizeState, revenueToCents } from "@/leads/domain";
import type { ActionResult } from "@/billing/discounts";
import type { BotLead } from "@/leads/intake";

const cut = (s: string | undefined | null, n: number) => s?.trim().slice(0, n) || null;

/**
 * Keeps a prospect the lead finder sent and the portal turned away, with the reason, so staff can look at it later.
 * The same externalId sent again updates its row (new reason, one more attempt) instead of piling up copies.
 */
export async function recordRejectedLead(raw: BotLead, reason: string): Promise<void> {
  try {
    const externalId = cut(raw.externalId, 120);
    const data = {
      companyName: cut(raw.companyName, 200),
      contactName: cut(raw.contactName, 200),
      email: cleanEmail(raw.email) ?? cut(raw.email, 200),
      phone: cut(raw.phone, 60),
      website: cleanWebsite(raw.website) ?? cut(raw.website, 300),
      state: normalizeState(raw.state) ?? cut(raw.state, 40),
      trade: cut(raw.trade, 80),
      estimatedRevenueCents: raw.estimatedAnnualRevenue === undefined || raw.estimatedAnnualRevenue === null || raw.estimatedAnnualRevenue === "" ? null : revenueToCents(raw.estimatedAnnualRevenue),
      sourceTag: cut(raw.sourceTag, 120),
      reason: reason.slice(0, 500),
    };
    const existing = externalId ? await db.rejectedLead.findFirst({ where: { externalId }, orderBy: { createdAt: "desc" } }) : null;
    if (existing) await db.rejectedLead.update({ where: { id: existing.id }, data: { ...data, attempts: { increment: 1 } } });
    else await db.rejectedLead.create({ data: { externalId, ...data } });
  } catch (e) {
    // Never let the log break the bot's response.
    console.error("[leads] could not record a rejected lead:", (e as Error).message);
  }
}

/** Newest first. Anyone who can see leads can see these. */
export async function listRejectedLeads(take = 300) {
  await requirePermission("leads.view");
  return db.rejectedLead.findMany({ orderBy: { updatedAt: "desc" }, take, include: { notes: { orderBy: { createdAt: "asc" } } } });
}

export const rejectedCount = () => db.rejectedLead.count();

/** Anyone who can add leads can leave a note on a rejected lead (why it was fine to skip, or that it should be re-sent). */
export async function addRejectedNote(rejectedId: string, text: string): Promise<ActionResult> {
  let actor: SessionUser;
  try {
    actor = await requirePermission("leads.add");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "You don't have permission to do that." };
    throw e;
  }
  const clean = text.trim().slice(0, 2000);
  if (!clean) return { ok: false, error: "Write the note first." };
  if (!(await db.rejectedLead.findUnique({ where: { id: rejectedId }, select: { id: true } }))) return { ok: false, error: "That rejected lead no longer exists." };
  await db.rejectedLeadNote.create({ data: { rejectedId, text: clean, authorId: actor.id, authorName: actor.name } });
  return { ok: true };
}

/** Owners and the Super Admin can clear one out once it's dealt with. */
export async function deleteRejectedLead(rejectedId: string): Promise<ActionResult> {
  try {
    await requirePermission("leads.add");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "You don't have permission to do that." };
    throw e;
  }
  await db.rejectedLead.deleteMany({ where: { id: rejectedId } });
  return { ok: true };
}
