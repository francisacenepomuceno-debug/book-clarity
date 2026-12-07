import type { LeadSource, LeadStage, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { requirePermission } from "@/auth/permissions";
import { ACTIVE_STAGES } from "@/leads/domain";

export type LeadFilter = { stage?: string; source?: string; partnerId?: string; q?: string; website?: "yes" | "no"; state?: string };

function where(f: LeadFilter): Prisma.LeadWhereInput {
  const w: Prisma.LeadWhereInput = {};
  if (f.stage === "active") w.stage = { in: ACTIVE_STAGES };
  else if (f.stage) w.stage = f.stage as LeadStage;
  if (f.source) w.source = f.source as LeadSource;
  if (f.partnerId) w.partnerId = f.partnerId;
  if (f.state) w.state = f.state;
  if (f.website === "yes") w.website = { not: null };
  if (f.website === "no") w.website = null;
  const q = f.q?.trim();
  if (q) w.OR = [{ contactName: { contains: q, mode: "insensitive" } }, { companyName: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }, { phone: { contains: q.replace(/\D/g, "") || q } }];
  return w;
}

export async function listLeads(f: LeadFilter = {}, take = 500) {
  await requirePermission("leads.view");
  return db.lead.findMany({ where: where(f), orderBy: [{ stageChangedAt: "asc" }], take, include: { partner: { select: { name: true } } } });
}

/** Leads matching a filter, for bulk email. */
export async function leadsForFilter(f: LeadFilter, take = 500) {
  return db.lead.findMany({ where: { ...where(f), email: { not: null } }, orderBy: { createdAt: "asc" }, take });
}

export async function leadDetail(id: string) {
  await requirePermission("leads.view");
  const lead = await db.lead.findUnique({ where: { id }, include: { partner: true, events: { orderBy: { createdAt: "desc" } } } });
  if (!lead) return null;
  const execIds = ((lead.commissionShares ?? []) as { executiveId: string }[]).map((s) => s.executiveId);
  const [execs, client] = await Promise.all([
    db.executive.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    lead.convertedClientId ? db.client.findUnique({ where: { id: lead.convertedClientId }, select: { id: true, name: true, companyName: true, stripeSubscriptionId: true } }) : null,
  ]);
  void execIds;
  return { lead, execs, client };
}

export async function stageCounts(): Promise<Record<string, number>> {
  const rows = await db.lead.groupBy({ by: ["stage"], _count: { _all: true } });
  return Object.fromEntries(rows.map((r) => [r.stage, r._count._all]));
}

/** How many leads sit under each tag: Bot leads, Manual, and one "Referral from <partner>" per partner. */
export async function tagCounts() {
  const rows = await db.lead.groupBy({ by: ["source", "partnerId"], _count: { _all: true } });
  const bot = rows.filter((r) => r.source === "BOT").reduce((n, r) => n + r._count._all, 0);
  const manual = rows.filter((r) => r.source === "MANUAL").reduce((n, r) => n + r._count._all, 0);
  const byPartner = new Map<string, number>();
  for (const r of rows) if (r.source === "PARTNER" && r.partnerId) byPartner.set(r.partnerId, (byPartner.get(r.partnerId) ?? 0) + r._count._all);
  return { bot, manual, byPartner };
}
