import type { Lead, LeadSource, LeadStage, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { ForbiddenError, requirePermission, type SessionUser } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { startOnboarding } from "@/onboarding/start";
import { affiliateRateProblem, setClientCommission } from "@/commissions/splits";
import { AFFILIATE_RATE_BP } from "@/domain/affiliate";
import type { ActionResult } from "@/billing/discounts";
import { cleanEmail, cleanWebsite, defaultShares, parseBotCommission, isNotNow, normalizeState, phoneKey, validShares, STAGE_LABEL, type ShareInput } from "@/leads/domain";
import { enrollInNurture, removeFromNurture } from "@/leads/nurture";
import { notifyOwnerOfNewLead } from "@/leads/notify";

const SETTING = "leads";
const FORBIDDEN = { ok: false as const, error: "You don't have permission to do that." };

export type LeadSettings = { ownerUserId: string | null; ownerExecutiveId: string | null; /** Who earns commission on bot leads: "" = the owner, "exec:<id>", or "split:<id>,<id>". */ botCommission: string };

export async function getLeadSettings(): Promise<LeadSettings> {
  const v = ((await db.setting.findUnique({ where: { key: SETTING } }))?.value ?? {}) as Partial<LeadSettings>;
  return { ownerUserId: v.ownerUserId ?? null, ownerExecutiveId: v.ownerExecutiveId ?? null, botCommission: v.botCommission ?? "" };
}

/** Super Admin: who owns the pipeline (works the leads) and which executive earns commission as that owner. */
export async function setLeadSettings(input: Omit<LeadSettings, "botCommission"> & { botCommission?: string }): Promise<ActionResult> {
  let actor: SessionUser;
  try {
    actor = await requirePermission("settings.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return FORBIDDEN;
    throw e;
  }
  const before = await getLeadSettings();
  const i: LeadSettings = { ...input, botCommission: input.botCommission ?? before.botCommission };
  if (i.ownerUserId && !(await db.user.findUnique({ where: { id: i.ownerUserId } }))) return { ok: false, error: "Choose the pipeline owner from the list." };
  if (i.ownerExecutiveId && !(await db.executive.findUnique({ where: { id: i.ownerExecutiveId } }))) return { ok: false, error: "Choose the executive from the list." };
  const botIds = parseBotCommission(i.botCommission);
  if (i.botCommission && botIds.length === 0) return { ok: false, error: "Choose who earns commission on bot leads from the list." };
  if (botIds.length && (await db.executive.count({ where: { id: { in: botIds } } })) !== botIds.length) return { ok: false, error: "Choose who earns commission on bot leads from the list." };
  await db.setting.upsert({ where: { key: SETTING }, create: { key: SETTING, value: i }, update: { value: i } });
  await writeAudit({ actorId: actor.id, action: "lead_settings_set", entity: "Setting", entityId: SETTING, before, after: i });
  return { ok: true };
}

/**
 * Open leads (not lost, not already a client) whose commission split is empty, with the split the current settings
 * would give a lead created today. Leads that would still get nobody are left out.
 */
async function leadsNeedingCommission(): Promise<{ id: string; shares: ShareInput[] }[]> {
  const [settings, leads] = await Promise.all([
    getLeadSettings(),
    db.lead.findMany({ where: { stage: { not: "LOST" }, convertedClientId: null }, select: { id: true, source: true, commissionShares: true, partner: { select: { executiveId: true } } } }),
  ]);
  const out: { id: string; shares: ShareInput[] }[] = [];
  for (const l of leads) {
    if (Array.isArray(l.commissionShares) && l.commissionShares.length > 0) continue;
    const shares = defaultShares({ source: l.source, ownerExecutiveId: settings.ownerExecutiveId, referrerExecutiveId: l.partner?.executiveId ?? null, botCommission: settings.botCommission });
    if (shares.length) out.push({ id: l.id, shares });
  }
  return out;
}

export async function countLeadsNeedingCommission(): Promise<number> {
  return (await leadsNeedingCommission()).length;
}

/** Super Admin: gives every open lead that has no commission split the split the current settings would give a new lead. Leads that already have one are not touched. */
export async function backfillLeadCommission(): Promise<ActionResult & { updated?: number }> {
  let actor: SessionUser;
  try {
    actor = await requirePermission("settings.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return FORBIDDEN;
    throw e;
  }
  const todo = await leadsNeedingCommission();
  for (const t of todo) {
    await db.lead.update({
      where: { id: t.id },
      data: { commissionShares: t.shares as unknown as Prisma.InputJsonValue, events: { create: { kind: "EDITED", text: "Commission set from the current settings", authorId: actor.id, authorName: actor.name } } },
    });
  }
  await writeAudit({ actorId: actor.id, action: "lead_commission_backfilled", entity: "Setting", entityId: SETTING, after: { updated: todo.length } });
  return { ok: true, updated: todo.length };
}

/**
 * Everyone allowed to see leads can look; only the pipeline owner (Jose) and the Super Admin move leads, change
 * them or hand them to onboarding. With no owner chosen yet, any Owner can.
 */
export function canWorkPipeline(u: { id: string; role: string }, s: LeadSettings): boolean {
  if (u.role === "SUPER_ADMIN") return true;
  if (u.role !== "OWNER") return false;
  return s.ownerUserId === null || s.ownerUserId === u.id;
}

export async function pipelineWorker(): Promise<SessionUser | null> {
  try {
    const u = await requirePermission("leads.add");
    return canWorkPipeline(u, await getLeadSettings()) ? u : null;
  } catch (e) {
    if (e instanceof ForbiddenError) return null;
    throw e;
  }
}

export type Duplicate = { kind: "lead" | "client"; id: string; label: string };

/** An existing lead or client with this email or phone. */
export async function findDuplicate(i: { email: string | null; phoneKey: string | null }, exceptLeadId?: string): Promise<Duplicate | null> {
  const ors: Prisma.LeadWhereInput[] = [];
  if (i.email) ors.push({ email: { equals: i.email, mode: "insensitive" } });
  if (i.phoneKey) ors.push({ phoneKey: i.phoneKey });
  if (ors.length === 0) return null;
  const lead = await db.lead.findFirst({ where: { OR: ors, ...(exceptLeadId ? { id: { not: exceptLeadId } } : {}) }, select: { id: true, contactName: true, companyName: true } });
  if (lead) return { kind: "lead", id: lead.id, label: lead.companyName || lead.contactName };
  const cors: Prisma.ClientWhereInput[] = [];
  if (i.email) cors.push({ email: { equals: i.email, mode: "insensitive" } });
  if (i.phoneKey) cors.push({ phone: { contains: i.phoneKey.slice(-4) } });
  const clients = await db.client.findMany({ where: { OR: cors }, select: { id: true, name: true, companyName: true, email: true, phone: true, stripeSubscriptionId: true }, take: 25 });
  const hit = clients.find((c) => (i.email && c.email?.toLowerCase() === i.email) || (i.phoneKey && phoneKey(c.phone) === i.phoneKey));
  return hit ? { kind: "client", id: hit.stripeSubscriptionId ?? hit.id, label: hit.companyName || hit.name } : null;
}

export type NewLead = {
  contactName: string;
  companyName?: string | null;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  state?: string | null;
  trade?: string | null;
  estimatedRevenueCents?: number | null;
  source: LeadSource;
  sourceTag?: string | null;
  externalId?: string | null;
  partnerId?: string | null;
  /** An existing client who sent us this lead. */
  referredByClientId?: string | null;
  /** Someone else who sent us this lead, typed in by name (not a client or partner in the portal). */
  referredByName?: string | null;
  /** The referrer (client or typed name) also earns commission on this lead, on top of the usual 10%. Staff-added leads only. */
  referrerCommission?: { ratePercent: number; payeeName?: string | null; /** A payee who isn't in commissions yet is added as an affiliate (exactly 10%), not as an executive. */ affiliate?: boolean } | null;
  stage?: LeadStage;
  note?: string | null;
};

/** Creates a lead (no permission check: callers decide who may). Never makes a duplicate. */
export async function createLeadRecord(i: NewLead, author?: { id: string; name: string } | null): Promise<{ ok: true; lead: Lead } | { ok: false; error: string; duplicate?: Duplicate }> {
  const contactName = i.contactName.trim().replace(/\s+/g, " ");
  const email = cleanEmail(i.email);
  const key = phoneKey(i.phone);
  if (!contactName) return { ok: false, error: "Enter the contact's name." };
  if (i.email?.trim() && !email) return { ok: false, error: "That email address doesn't look right." };
  if (i.phone?.trim() && !key) return { ok: false, error: "Enter a 10-digit US phone number." };
  if (!email && !key) return { ok: false, error: "Enter an email address or a phone number." };
  const website = i.website?.trim() ? cleanWebsite(i.website) : null;
  if (i.website?.trim() && !website) return { ok: false, error: "That website address doesn't look right." };
  const dup = await findDuplicate({ email, phoneKey: key });
  if (dup) return { ok: false, error: `Already ${dup.kind === "lead" ? "a lead" : "a client"}: ${dup.label}.`, duplicate: dup };
  if (i.externalId && (await db.lead.findUnique({ where: { source_externalId: { source: i.source, externalId: i.externalId } } }))) return { ok: false, error: "Already received (same id)." };

  const [settings, partner] = await Promise.all([getLeadSettings(), i.partnerId ? db.referralPartner.findUnique({ where: { id: i.partnerId } }) : null]);
  if (i.partnerId && !partner) return { ok: false, error: "Choose the referral partner from the list." };
  const typedReferrer = i.referredByName?.trim().replace(/\s+/g, " ").slice(0, 120) || null;
  if ([i.partnerId, i.referredByClientId, typedReferrer].filter(Boolean).length > 1) return { ok: false, error: "Choose one referrer: a partner, a client, or a name." };
  const referrer = i.referredByClientId ? await db.client.findUnique({ where: { id: i.referredByClientId }, select: { id: true, name: true, companyName: true } }) : null;
  if (i.referredByClientId && !referrer) return { ok: false, error: "Choose the client who referred them from the list." };
  const referrerName = referrer ? referrer.companyName || referrer.name : typedReferrer;
  const shares = defaultShares({ source: i.source, ownerExecutiveId: settings.ownerExecutiveId, referrerExecutiveId: partner?.executiveId ?? null, botCommission: settings.botCommission });
  let referrerPay: { name: string; ratePercent: number } | null = null;
  if (i.referrerCommission) {
    if (partner) return { ok: false, error: "A partner's commission is set on the partner. Choose a client or type a name to pay a referrer." };
    if (!referrerName) return { ok: false, error: "Choose or type who referred them before giving them commission." };
    const rate = i.referrerCommission.ratePercent;
    if (!(rate > 0 && rate <= 30)) return { ok: false, error: "The referrer's commission must be more than 0% and at most 30%." };
    const payeeName = (i.referrerCommission.payeeName?.trim().replace(/\s+/g, " ") || (referrer ? referrer.name : referrerName)).slice(0, 120);
    const exec = (await db.executive.findFirst({ where: { name: { equals: payeeName, mode: "insensitive" } } })) ?? null;
    if (exec && !exec.active) return { ok: false, error: `${exec.name} is switched off in commissions. Turn them on first, or use another name.` };
    const pending: ShareInput[] = shares.map((s) => ({ ...s }));
    const same = exec ? pending.find((s) => s.executiveId === exec.id) : undefined;
    if (same) same.ratePercent += rate;
    else pending.push({ executiveId: exec?.id ?? "new", ratePercent: rate });
    const bad = validShares(pending);
    if (bad) return { ok: false, error: bad };
    const affiliateBad = await affiliateRateProblem(pending);
    if (affiliateBad) return { ok: false, error: affiliateBad };
    if (!exec && i.referrerCommission.affiliate && Math.round(rate * 100) !== AFFILIATE_RATE_BP) return { ok: false, error: `${payeeName} would be a new affiliate: the rate must be exactly 10%.` };
    const payee = exec ?? (await db.executive.create({ data: { name: payeeName, ...(i.referrerCommission.affiliate ? { kind: "AFFILIATE" as const } : {}) } }));
    if (!exec) await writeAudit({ actorId: author?.id ?? null, action: "executive_added", entity: "Executive", entityId: payee.id, after: { name: payeeName, from: "lead referral" } });
    const existing = shares.find((s) => s.executiveId === payee.id);
    if (existing) existing.ratePercent += rate;
    else shares.push({ executiveId: payee.id, ratePercent: rate });
    referrerPay = { name: payee.name, ratePercent: rate };
  }
  const lead = await db.lead.create({
    data: {
      stage: i.stage ?? (partner ? "PENDING_INTRO" : "NEW_LEAD"),
      contactName,
      companyName: i.companyName?.trim() || null,
      email,
      phone: key ? `${key.slice(0, 3)}-${key.slice(3, 6)}-${key.slice(6)}` : null,
      phoneKey: key,
      website,
      state: normalizeState(i.state),
      trade: i.trade?.trim().slice(0, 80) || null,
      estimatedRevenueCents: i.estimatedRevenueCents ?? null,
      source: i.source,
      sourceTag: i.sourceTag?.trim() || (referrerName ? (referrer ? `Referred by client: ${referrerName}` : `Referred by: ${referrerName}`) : null),
      externalId: i.externalId?.trim() || null,
      partnerId: partner?.id ?? null,
      referredByClientId: referrer?.id ?? null,
      ownerUserId: settings.ownerUserId,
      commissionShares: shares.length ? (shares as unknown as Prisma.InputJsonValue) : undefined,
      events: { create: [{ kind: "CREATED", text: i.sourceTag?.trim() || null, authorId: author?.id ?? null, authorName: author?.name ?? null }, ...(i.note?.trim() ? [{ kind: "NOTE", text: i.note.trim().slice(0, 2000), authorId: author?.id ?? null, authorName: author?.name ?? null }] : [])] },
    },
  });
  // A partner marked "don't email the owner" (Albert) sends leads without a notice.
  if (!partner || partner.notifyOwner) await notifyOwnerOfNewLead(lead, partner?.name ?? null, referrerName ? { name: referrerName, isClient: !!referrer } : null, i.note?.trim() || null, referrerPay).catch((e) => console.error("[leads] owner notice:", (e as Error).message));
  return { ok: true, lead };
}

/** Staff: add a lead by hand (Albert's leads are tagged to his partner record). */
export async function addLead(i: Omit<NewLead, "source"> & { partnerId?: string | null }): Promise<ActionResult<{ leadId: string }>> {
  let actor: SessionUser;
  try {
    actor = await requirePermission("leads.add");
  } catch (e) {
    if (e instanceof ForbiddenError) return FORBIDDEN;
    throw e;
  }
  const r = await createLeadRecord({ ...i, source: i.partnerId ? "PARTNER" : "MANUAL" }, actor);
  if (!r.ok) return { ok: false, error: r.error };
  await writeAudit({ actorId: actor.id, action: "lead_added", entity: "Lead", entityId: r.lead.id, after: { source: r.lead.source } });
  return { ok: true, leadId: r.lead.id };
}

const authorOf = (u: SessionUser) => ({ authorId: u.id, authorName: u.name });

/** Moves a lead to another stage. Lost needs a reason; "not now" and Nurture start the follow-up sequence. */
export async function moveLeadStage(leadId: string, to: LeadStage, i: { reason?: string; note?: string } = {}): Promise<ActionResult<{ nurture?: string }>> {
  const actor = await pipelineWorker();
  if (!actor) return FORBIDDEN;
  const lead = await db.lead.findUnique({ where: { id: leadId } });
  if (!lead) return { ok: false, error: "Lead not found." };
  if (lead.convertedClientId) return { ok: false, error: "This lead already became a client. Follow them on the Onboarding page." };
  if (lead.stage === to) return { ok: true };
  const reason = i.reason?.trim() ?? "";
  if (to === "LOST" && !reason) return { ok: false, error: "Say why this lead was lost (for example \"Not now\" or \"Went with someone else\")." };
  const now = new Date();
  const updated = await db.lead.update({
    where: { id: leadId },
    data: {
      stage: to,
      stageChangedAt: now,
      lostReason: to === "LOST" ? reason.slice(0, 300) : null,
      ...(to === "COMMITTED" && !lead.committedAt ? { committedAt: now } : {}),
      events: { create: { kind: "STAGE", fromStage: lead.stage, toStage: to, text: [to === "LOST" ? reason : "", i.note?.trim()].filter(Boolean).join(" · ") || null, ...authorOf(actor) } },
    },
  });
  let nurture: string | undefined;
  if (to === "NURTURE" || (to === "LOST" && isNotNow(reason))) {
    nurture = await enrollInNurture(updated);
  } else if (updated.nurtureEnrolledAt && to !== "LOST") {
    nurture = await removeFromNurture(updated);
  }
  if (nurture && nurture !== "not_set_up" && nurture !== "unchanged") await db.leadEvent.create({ data: { leadId, kind: "NURTURE", text: nurture, ...authorOf(actor) } });
  await writeAudit({ actorId: actor.id, action: "lead_stage_changed", entity: "Lead", entityId: leadId, before: { stage: lead.stage }, after: { stage: to, reason: reason || null } });
  return { ok: true, nurture };
}

/** Anyone who can add leads can leave a note (Albert too). */
export async function addLeadNote(leadId: string, text: string): Promise<ActionResult> {
  let actor: SessionUser;
  try {
    actor = await requirePermission("leads.add");
  } catch (e) {
    if (e instanceof ForbiddenError) return FORBIDDEN;
    throw e;
  }
  const clean = text.trim().slice(0, 2000);
  if (!clean) return { ok: false, error: "Write the note first." };
  if (!(await db.lead.findUnique({ where: { id: leadId }, select: { id: true } }))) return { ok: false, error: "Lead not found." };
  await db.leadEvent.create({ data: { leadId, kind: "NOTE", text: clean, ...authorOf(actor) } });
  await db.lead.update({ where: { id: leadId }, data: { updatedAt: new Date() } });
  return { ok: true };
}

export type LeadEdit = {
  contactName: string;
  companyName: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  nextFollowUpOn: string | null; // YYYY-MM-DD
  discountNote: string | null;
  shares: ShareInput[];
  /** Someone not yet in commissions, added by name (or found by name if they already exist). */
  newPeople?: { name: string; ratePercent: number }[];
};

export async function updateLead(leadId: string, i: LeadEdit): Promise<ActionResult> {
  const actor = await pipelineWorker();
  if (!actor) return FORBIDDEN;
  const lead = await db.lead.findUnique({ where: { id: leadId } });
  if (!lead) return { ok: false, error: "Lead not found." };
  const contactName = i.contactName.trim();
  const email = cleanEmail(i.email);
  const key = phoneKey(i.phone);
  if (!contactName) return { ok: false, error: "Enter the contact's name." };
  if (i.email?.trim() && !email) return { ok: false, error: "That email address doesn't look right." };
  if (i.phone?.trim() && !key) return { ok: false, error: "Enter a 10-digit US phone number." };
  if (!email && !key) return { ok: false, error: "Keep an email address or a phone number." };
  const website = i.website?.trim() ? cleanWebsite(i.website) : null;
  if (i.website?.trim() && !website) return { ok: false, error: "That website address doesn't look right." };
  const bad = validShares(i.shares);
  if (bad) return { ok: false, error: bad };
  const affiliateBadOld = await affiliateRateProblem(i.shares);
  if (affiliateBadOld) return { ok: false, error: affiliateBadOld };
  if (i.shares.length) {
    const found = await db.executive.count({ where: { id: { in: i.shares.map((s) => s.executiveId) }, active: true } });
    if (found !== i.shares.length) return { ok: false, error: "Pick the commission people from the list." };
  }
  const shares: ShareInput[] = i.shares.map((s) => ({ ...s }));
  const created: { id: string; name: string }[] = [];
  const people = (i.newPeople ?? []).map((n) => ({ name: n.name.trim().replace(/\s+/g, " ").slice(0, 120), ratePercent: n.ratePercent })).filter((n) => n.name || n.ratePercent);
  if (people.length) {
    // Check everything (names, rates, the 30% total) before creating anyone.
    const planned: { name: string; exec: { id: string; name: string } | null; ratePercent: number }[] = [];
    const pending: ShareInput[] = shares.map((s) => ({ ...s }));
    for (const n of people) {
      if (!n.name) return { ok: false, error: "Type the person's name." };
      if (!(n.ratePercent > 0 && n.ratePercent <= 30)) return { ok: false, error: `${n.name}'s commission must be more than 0% and at most 30%.` };
      const exec = (await db.executive.findFirst({ where: { name: { equals: n.name, mode: "insensitive" } } })) ?? null;
      if (exec && !exec.active) return { ok: false, error: `${exec.name} is switched off in commissions. Turn them on first, or use another name.` };
      const key = exec?.id ?? `new:${n.name.toLowerCase()}`;
      const same = pending.find((s) => s.executiveId === key);
      if (same) same.ratePercent += n.ratePercent;
      else pending.push({ executiveId: key, ratePercent: n.ratePercent });
      planned.push({ name: n.name, exec, ratePercent: n.ratePercent });
    }
    const badNew = validShares(pending);
    if (badNew) return { ok: false, error: badNew };
    const affiliateBadNew = await affiliateRateProblem(pending);
    if (affiliateBadNew) return { ok: false, error: affiliateBadNew };
    for (const n of planned) {
      let payee = n.exec ?? created.find((c) => c.name.toLowerCase() === n.name.toLowerCase());
      if (!payee) { payee = await db.executive.create({ data: { name: n.name } }); created.push(payee); }
      const existing = shares.find((s) => s.executiveId === payee!.id);
      if (existing) existing.ratePercent += n.ratePercent;
      else shares.push({ executiveId: payee.id, ratePercent: n.ratePercent });
    }
  }
  const dup = await findDuplicate({ email, phoneKey: key }, leadId);
  if (dup && dup.kind === "lead") return { ok: false, error: `Another lead already has that email or phone: ${dup.label}.` };
  if (i.nextFollowUpOn && !/^\d{4}-\d{2}-\d{2}$/.test(i.nextFollowUpOn)) return { ok: false, error: "Pick a valid follow-up date." };
  await db.lead.update({
    where: { id: leadId },
    data: {
      contactName,
      companyName: i.companyName?.trim() || null,
      email,
      phone: key ? `${key.slice(0, 3)}-${key.slice(3, 6)}-${key.slice(6)}` : null,
      phoneKey: key,
      website,
      nextFollowUpOn: i.nextFollowUpOn ? new Date(`${i.nextFollowUpOn}T12:00:00Z`) : null,
      discountNote: i.discountNote?.trim() || null,
      commissionShares: shares.length ? (shares as unknown as Prisma.InputJsonValue) : (null as unknown as undefined),
      events: { create: { kind: "EDITED", ...authorOf(actor) } },
    },
  });
  for (const c of created) await writeAudit({ actorId: actor.id, action: "executive_added", entity: "Executive", entityId: c.id, after: { name: c.name, from: "lead edit" } });
  await writeAudit({ actorId: actor.id, action: "lead_edited", entity: "Lead", entityId: leadId });
  return { ok: true };
}

/**
 * A committed lead becomes a client: the onboarding link is sent, and the lead's commission split is set on the
 * client (the usual 10%, Jose alone or split with the referrer).
 */
export async function convertLead(leadId: string, packageId: string | null): Promise<ActionResult<{ clientId: string; url: string; warning?: string }>> {
  const actor = await pipelineWorker();
  if (!actor) return FORBIDDEN;
  const lead = await db.lead.findUnique({ where: { id: leadId } });
  if (!lead) return { ok: false, error: "Lead not found." };
  if (lead.convertedClientId) return { ok: false, error: "This lead is already a client." };
  if (!lead.email) return { ok: false, error: "Add the lead's email address first: the onboarding link is sent there." };
  const dup = await findDuplicate({ email: lead.email, phoneKey: null });
  if (dup?.kind === "client") return { ok: false, error: `${dup.label} is already a client with this email.` };
  let started;
  try {
    started = await startOnboarding({ name: lead.contactName, companyName: lead.companyName, email: lead.email, phone: lead.phone, type: "DIRECT", packageId });
  } catch (e) {
    if (e instanceof ForbiddenError) return FORBIDDEN;
    throw e;
  }
  if (!started.ok) return { ok: false, error: started.error };
  const now = new Date();
  const removed = await removeFromNurture(lead);
  await db.lead.update({
    where: { id: leadId },
    data: {
      convertedClientId: started.clientId,
      stage: "COMMITTED",
      stageChangedAt: now,
      committedAt: lead.committedAt ?? now,
      lostReason: null,
      events: { create: { kind: "CONVERTED", text: removed === "removed" ? "Onboarding started; removed from nurture" : "Onboarding started", ...authorOf(actor) } },
    },
  });
  let warning: string | undefined;
  const shares = ((lead.commissionShares ?? []) as unknown as ShareInput[]) ?? [];
  if (shares.length) {
    try {
      const r = await setClientCommission(started.clientId, { shares, effectiveFrom: now });
      if (!r.ok) warning = `Onboarding started, but the commission split wasn't saved: ${r.error} Set it on the client page.`;
    } catch (e) {
      warning = `Onboarding started, but the commission split wasn't saved (${(e as Error).message}). Set it on the client page.`;
    }
  } else {
    warning = "Onboarding started. No commission split was set on this lead: set who earns commission on the client page.";
  }
  await writeAudit({ actorId: actor.id, action: "lead_converted", entity: "Lead", entityId: leadId, after: { clientId: started.clientId, stage: STAGE_LABEL.COMMITTED } });
  return { ok: true, clientId: started.clientId, url: started.url, ...(warning ? { warning } : {}) };
}
