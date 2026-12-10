import { db } from "@/lib/db";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import type { ActionResult } from "@/billing/discounts";
import { signLink, verifyLink } from "@/lib/links";
import { baseUrl } from "@/notify/payments";
import { cleanEmail, phoneKey } from "@/leads/domain";
import { createLeadRecord, pipelineWorker } from "@/leads/service";

const FORBIDDEN = { ok: false as const, error: "You don't have permission to do that." };
const PURPOSE = "referral";

export const referralUrl = (partnerId: string, base: string = baseUrl()) => `${base}/refer/${signLink(PURPOSE, partnerId)}`;

export async function listPartners() {
  await requirePermission("leads.view");
  const [partners, counts, execs] = await Promise.all([
    db.referralPartner.findMany({ orderBy: { name: "asc" } }),
    db.lead.groupBy({ by: ["partnerId"], where: { partnerId: { not: null } }, _count: { _all: true } }),
    db.executive.findMany({ select: { id: true, name: true } }),
  ]);
  const n = new Map(counts.map((c) => [c.partnerId, c._count._all]));
  const e = new Map(execs.map((x) => [x.id, x.name]));
  return partners.map((p) => ({ ...p, leadCount: n.get(p.id) ?? 0, executiveName: p.executiveId ? e.get(p.executiveId) ?? null : null, link: referralUrl(p.id) }));
}

export async function addPartner(i: { name: string; email?: string; phone?: string; executiveId?: string; notes?: string }): Promise<ActionResult> {
  const actor = await pipelineWorker();
  if (!actor) return FORBIDDEN;
  const name = i.name.trim().replace(/\s+/g, " ");
  if (!name) return { ok: false, error: "Enter the partner's name." };
  if (i.email?.trim() && !cleanEmail(i.email)) return { ok: false, error: "That email address doesn't look right." };
  if (i.phone?.trim() && !phoneKey(i.phone)) return { ok: false, error: "Enter a 10-digit US phone number." };
  if (i.executiveId && !(await db.executive.findUnique({ where: { id: i.executiveId } }))) return { ok: false, error: "Choose the executive from the list." };
  if (await db.referralPartner.findFirst({ where: { name: { equals: name, mode: "insensitive" } } })) return { ok: false, error: `${name} is already a partner.` };
  const p = await db.referralPartner.create({ data: { name, email: cleanEmail(i.email), phone: phoneKey(i.phone), notes: i.notes?.trim() || null, executiveId: i.executiveId || null } });
  await writeAudit({ actorId: actor.id, action: "referral_partner_added", entity: "ReferralPartner", entityId: p.id, after: { name } });
  return { ok: true };
}

export async function setPartnerActive(partnerId: string, active: boolean): Promise<ActionResult> {
  try {
    const actor = await pipelineWorker();
    if (!actor) return FORBIDDEN;
    await db.referralPartner.update({ where: { id: partnerId }, data: { active } });
    await writeAudit({ actorId: actor.id, action: active ? "referral_partner_on" : "referral_partner_off", entity: "ReferralPartner", entityId: partnerId });
    return { ok: true };
  } catch (e) {
    if (e instanceof ForbiddenError) return FORBIDDEN;
    throw e;
  }
}

/** Whether the pipeline owner is emailed when this partner sends a lead. */
export async function setPartnerNotifyOwner(partnerId: string, notifyOwner: boolean): Promise<ActionResult> {
  try {
    const actor = await pipelineWorker();
    if (!actor) return FORBIDDEN;
    await db.referralPartner.update({ where: { id: partnerId }, data: { notifyOwner } });
    await writeAudit({ actorId: actor.id, action: notifyOwner ? "referral_partner_notify_on" : "referral_partner_notify_off", entity: "ReferralPartner", entityId: partnerId });
    return { ok: true };
  } catch (e) {
    if (e instanceof ForbiddenError) return FORBIDDEN;
    throw e;
  }
}

/** The partner behind a referral link, or null if the link is invalid or the partner is switched off. */
export async function partnerForToken(token: string) {
  const id = verifyLink(PURPOSE, token);
  const p = id ? await db.referralPartner.findUnique({ where: { id } }) : null;
  return p?.active ? p : null;
}

/** Public: someone fills in a partner's referral link. No sign-in; the signed link says who referred them. */
export async function submitReferral(token: string, i: { contactName: string; companyName?: string; email?: string; phone?: string; note?: string }): Promise<ActionResult> {
  const partner = await partnerForToken(token);
  if (!partner) return { ok: false, error: "This link isn't valid any more. Please contact Book Clarity." };
  const r = await createLeadRecord({ ...i, email: i.email, phone: i.phone, note: i.note ? `From the referral form: ${i.note.trim()}` : null, source: "PARTNER", sourceTag: `Referral link: ${partner.name}`, partnerId: partner.id });
  // Someone already known: thank them the same way, so the form can't be used to find out who is a client.
  if (!r.ok && !r.duplicate) return { ok: false, error: r.error };
  return { ok: true };
}
