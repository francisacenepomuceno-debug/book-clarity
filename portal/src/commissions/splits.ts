import type { ClientStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { randomUUID } from "node:crypto";
import { monthOf, startOfDayIn, validateSplit } from "@/domain/commission";
import { AFFILIATE_RATE_BP, affiliateProblem } from "@/domain/affiliate";
import { commissionGroup, explainUnearnedPayments, groupSubsOf, recomputeClient, recordPaymentCommission } from "@/commissions/engine";
import { postAceCommission } from "@/ace/slots";
import { writeAudit } from "@/audit/log";
import type { ActionResult } from "@/billing/discounts";

const FORBIDDEN = { ok: false as const, error: "You don't have permission to do that." };

async function owner() {
  try {
    return await requirePermission("commissions.markPaid");
  } catch (e) {
    if (e instanceof ForbiddenError) return null;
    throw e;
  }
}

export async function addExecutive(name: string, kind: "PARTNER" | "AFFILIATE" = "PARTNER"): Promise<ActionResult<{ executiveId: string }>> {
  const actor = await owner();
  if (!actor) return FORBIDDEN;
  const clean = name.trim().replace(/\s+/g, " ");
  if (!clean) return { ok: false, error: "Enter a name." };
  if (await db.executive.findFirst({ where: { name: { equals: clean, mode: "insensitive" } } })) {
    return { ok: false, error: `${clean} is already on the list.` };
  }
  const e = await db.executive.create({ data: { name: clean, kind } });
  await writeAudit({ actorId: actor.id, action: "executive_added", entity: "Executive", entityId: e.id, after: { name: clean, kind } });
  return { ok: true, executiveId: e.id };
}

/**
 * Owners: count one paid bill for commission even though the portal had set it aside as history (or hadn't posted it yet).
 * It still needs a commission owner in force on the paid date and a month left in the window; if those fail nothing changes.
 */
export async function countPaymentForCommission(invoiceId: string): Promise<ActionResult> {
  const actor = await owner();
  if (!actor) return FORBIDDEN;
  const inv = await db.invoice.findUnique({ where: { id: invoiceId } });
  if (!inv?.clientId || inv.kind !== "SUBSCRIPTION" || inv.status !== "paid" || !inv.paidAt) return { ok: false, error: "That bill isn't a paid subscription bill." };
  if (await db.commissionEntry.count({ where: { invoiceId, kind: "EARNED" } })) return { ok: false, error: "That payment already earned commission." };
  const wasHistory = inv.backfilled;
  if (wasHistory) await db.invoice.update({ where: { id: invoiceId }, data: { backfilled: false } });
  const lines = await recordPaymentCommission(invoiceId);
  if (lines === 0) {
    if (wasHistory) await db.invoice.update({ where: { id: invoiceId }, data: { backfilled: true } });
    const why = (await explainUnearnedPayments(inv.clientId, 12)).find((u) => u.invoiceId === invoiceId)?.reason;
    return { ok: false, error: why ?? "It couldn't be counted. Check the commission owner and the months already earned." };
  }
  await writeAudit({ actorId: actor.id, action: "commission_payment_counted", entity: "Invoice", entityId: invoiceId, after: { wasHistory, lines } });
  return { ok: true };
}

/**
 * Owners: add one commission line by hand, e.g. for a client who paid outside Stripe. It posts to the month of its date,
 * shows on that month's statement with its note, and never counts toward the client's 12 paid months. Refused if that
 * month is already marked paid (the statement is frozen).
 */
export async function addCommissionLine(i: {
  executiveId: string;
  clientId: string;
  date: string; // YYYY-MM-DD
  baseCents: number;
  ratePercent: number;
  note: string;
}): Promise<ActionResult<{ entryId: string }>> {
  const actor = await owner();
  if (!actor) return FORBIDDEN;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.date)) return { ok: false, error: "Pick the date this commission belongs to." };
  if (!Number.isInteger(i.baseCents) || i.baseCents <= 0) return { ok: false, error: "Enter the amount the client paid." };
  if (!(i.ratePercent > 0 && i.ratePercent <= 100)) return { ok: false, error: "Enter the commission rate, such as 10." };
  const note = i.note.trim().slice(0, 200);
  if (!note) return { ok: false, error: "Add a short note saying what this is for." };
  const [exec, client] = await Promise.all([db.executive.findUnique({ where: { id: i.executiveId } }), db.client.findUnique({ where: { id: i.clientId } })]);
  if (!exec) return { ok: false, error: "Choose the executive." };
  if (!client) return { ok: false, error: "Choose the client." };
  const occurredAt = startOfDayIn(i.date, process.env.BUSINESS_TZ ?? "America/New_York");
  const month = monthOf(occurredAt, process.env.BUSINESS_TZ ?? "America/New_York");
  const paid = await db.commissionStatement.findUnique({ where: { executiveId_month: { executiveId: exec.id, month } } });
  if (paid?.status === "PAID") return { ok: false, error: `${exec.name}'s ${month} statement is already paid and locked. Use a date in an open month.` };
  const rateBp = Math.round(i.ratePercent * 100);
  const entry = await db.commissionEntry.create({
    data: {
      executiveId: exec.id,
      clientId: client.id,
      invoiceId: `manual:${randomUUID()}`,
      kind: "MANUAL",
      baseCents: i.baseCents,
      rateBp,
      amountCents: Math.round((i.baseCents * rateBp) / 10000),
      occurredAt,
      month,
      note,
    },
  });
  await writeAudit({ actorId: actor.id, action: "commission_line_added", entity: "CommissionEntry", entityId: entry.id, after: { executive: exec.name, client: client.name, month, baseCents: i.baseCents, rateBp, note } });
  return { ok: true, entryId: entry.id };
}

/**
 * Owners: move one commission line to a different month's statement, e.g. commission for payments from before payouts
 * began that is now paid with a later month. Both months must still be open (not marked paid), and the target can't be
 * in the future. The payment itself, its payout number and the client's paid months are unchanged.
 */
export async function moveCommissionLine(entryId: string, toMonth: string): Promise<ActionResult> {
  const actor = await owner();
  if (!actor) return FORBIDDEN;
  const tz = process.env.BUSINESS_TZ ?? "America/New_York";
  if (!/^\d{4}-\d{2}$/.test(toMonth)) return { ok: false, error: "Pick the month to move it to." };
  if (toMonth > monthOf(new Date(), tz)) return { ok: false, error: "It can't be moved to a month that hasn't started." };
  const e = await db.commissionEntry.findUnique({ where: { id: entryId } });
  if (!e) return { ok: false, error: "That line no longer exists. Refresh and try again." };
  if (e.month === toMonth) return { ok: false, error: "It's already in that month." };
  const statements = await db.commissionStatement.findMany({ where: { executiveId: e.executiveId, month: { in: [e.month, toMonth] }, status: "PAID" } });
  if (statements.some((s) => s.month === e.month)) return { ok: false, error: `${e.month} is already paid and locked, so its lines can't move.` };
  if (statements.some((s) => s.month === toMonth)) return { ok: false, error: `${toMonth} is already paid and locked. Choose an open month.` };
  await db.commissionEntry.update({ where: { id: entryId }, data: { month: toMonth } });
  await writeAudit({ actorId: actor.id, action: "commission_line_moved", entity: "CommissionEntry", entityId: entryId, before: { month: e.month }, after: { month: toMonth, amountCents: e.amountCents } });
  return { ok: true };
}

/** Owners: remove a line that was added by hand (never a payment line), while its month is still open. */
export async function removeCommissionLine(entryId: string): Promise<ActionResult> {
  const actor = await owner();
  if (!actor) return FORBIDDEN;
  const e = await db.commissionEntry.findUnique({ where: { id: entryId } });
  if (!e || e.kind !== "MANUAL") return { ok: false, error: "Only lines added by hand can be removed." };
  const st = await db.commissionStatement.findUnique({ where: { executiveId_month: { executiveId: e.executiveId, month: e.month } } });
  if (st?.status === "PAID") return { ok: false, error: "That month is already paid and locked." };
  await db.commissionEntry.delete({ where: { id: entryId } });
  await writeAudit({ actorId: actor.id, action: "commission_line_removed", entity: "CommissionEntry", entityId: entryId, before: { month: e.month, amountCents: e.amountCents, note: e.note } });
  return { ok: true };
}

export const PAYOUT_METHODS = ["Zelle", "ACH (bank to bank)", "Check", "PayPal", "QuickBooks Bill Pay", "Wire transfer", "Cash", "Other"] as const;

/** Owners: how an executive is paid. The note is free text (e.g. the Zelle email); never enter a full bank account number. */
export async function setExecutivePayout(executiveId: string, method: string, details: string): Promise<ActionResult> {
  const actor = await owner();
  if (!actor) return FORBIDDEN;
  const e = await db.executive.findUnique({ where: { id: executiveId } });
  if (!e) return { ok: false, error: "Executive not found. Refresh and try again." };
  const m = method.trim();
  if (m && !(PAYOUT_METHODS as readonly string[]).includes(m)) return { ok: false, error: "Choose one of the listed payout methods." };
  const d = m ? details.trim().slice(0, 200) || null : null;
  await db.executive.update({ where: { id: executiveId }, data: { payoutMethod: m || null, payoutDetails: d } });
  await writeAudit({ actorId: actor.id, action: "executive_payout_set", entity: "Executive", entityId: executiveId, before: { method: e.payoutMethod, details: e.payoutDetails }, after: { method: m || null, details: d } });
  return { ok: true };
}

/**
 * Owners: merges a duplicate executive into another (e.g. "Albert" into "Albert Assad"). Their commission splits,
 * ledger lines and statements move over, then the duplicate is removed. A line both already have is kept once.
 */
export async function mergeExecutive(fromId: string, intoId: string): Promise<ActionResult> {
  const actor = await owner();
  if (!actor) return FORBIDDEN;
  if (!fromId || !intoId || fromId === intoId) return { ok: false, error: "Choose a different executive to merge into." };
  const [from, into] = await Promise.all([db.executive.findUnique({ where: { id: fromId } }), db.executive.findUnique({ where: { id: intoId } })]);
  if (!from || !into) return { ok: false, error: "Executive not found. Refresh and try again." };
  const moved = await db.$transaction(async (tx) => {
    const shares = await tx.commissionShare.updateMany({ where: { executiveId: fromId }, data: { executiveId: intoId } });
    let lines = 0;
    for (const e of await tx.commissionEntry.findMany({ where: { executiveId: fromId } })) {
      const dup = await tx.commissionEntry.findFirst({ where: { executiveId: intoId, invoiceId: e.invoiceId, kind: e.kind, refundKey: e.refundKey } });
      if (dup) await tx.commissionEntry.delete({ where: { id: e.id } });
      else { await tx.commissionEntry.update({ where: { id: e.id }, data: { executiveId: intoId } }); lines++; }
    }
    for (const s of await tx.commissionStatement.findMany({ where: { executiveId: fromId } })) {
      const other = await tx.commissionStatement.findUnique({ where: { executiveId_month: { executiveId: intoId, month: s.month } } });
      if (!other) await tx.commissionStatement.update({ where: { id: s.id }, data: { executiveId: intoId } });
      else {
        // Both had a statement for the month: one stays; it counts as paid if either was paid.
        if (s.status === "PAID" && other.status !== "PAID") {
          await tx.commissionStatement.update({ where: { id: other.id }, data: { status: "PAID", paidAt: s.paidAt, paidById: s.paidById, totalCents: (other.totalCents ?? 0) + (s.totalCents ?? 0) } });
        }
        await tx.commissionStatement.delete({ where: { id: s.id } });
      }
    }
    await tx.executive.delete({ where: { id: fromId } });
    return { shares: shares.count, lines };
  });
  await writeAudit({ actorId: actor.id, action: "executive_merged", entity: "Executive", entityId: intoId, before: { name: from.name, id: fromId }, after: { into: into.name, ...moved } });
  return { ok: true };
}

/**
 * Sets who earns commission on a client from a date forward (a new split version; old versions are kept),
 * optionally records paid months already earned before the portal, then records any commission now due.
 */
export async function setClientCommission(
  clientId: string,
  input: { shares: { executiveId: string; ratePercent: number }[]; effectiveFrom: Date; monthsBeforePortal?: number; windowMonths?: number | null },
): Promise<ActionResult> {
  const actor = await owner();
  if (!actor) return FORBIDDEN;

  const shares = input.shares.map((s) => ({ executiveId: s.executiveId, rateBp: Math.round(s.ratePercent * 100) }));
  if (input.shares.some((s) => Math.abs(s.ratePercent * 100 - Math.round(s.ratePercent * 100)) > 1e-9)) {
    return { ok: false, error: "Use at most two decimal places for percentages." };
  }
  const v = validateSplit(shares);
  if (!v.ok) return v;
  const execs = await db.executive.findMany({ where: { id: { in: shares.map((s) => s.executiveId) }, active: true } });
  if (execs.length !== shares.length) return { ok: false, error: "Pick executives from the list." };
  if (input.monthsBeforePortal !== undefined && (!Number.isInteger(input.monthsBeforePortal) || input.monthsBeforePortal < 0 || input.monthsBeforePortal > 12)) {
    return { ok: false, error: "Months already earned must be a whole number from 0 to 12." };
  }
  if (input.windowMonths != null && (!Number.isInteger(input.windowMonths) || input.windowMonths < 1 || input.windowMonths > 12)) {
    return { ok: false, error: "Commission months must be a whole number from 1 to 12." };
  }
  if (Number.isNaN(input.effectiveFrom.getTime())) return { ok: false, error: "Pick a valid start date." };

  const client = await db.client.findUnique({ where: { id: clientId } });
  if (!client) return { ok: false, error: "Client not found." };
  // Affiliates: exactly 10%, never on an ACE client.
  const problem = affiliateProblem(shares.map((s) => ({ name: execs.find((e) => e.id === s.executiveId)!.name, kind: execs.find((e) => e.id === s.executiveId)!.kind, rateBp: s.rateBp })), client.type);
  if (problem) return { ok: false, error: problem };
  const before = {
    shares: await db.commissionShare.findMany({ where: { clientId }, orderBy: { effectiveFrom: "asc" } }),
    monthsBeforePortal: client.commissionMonthsBeforePortal,
    windowMonths: client.commissionWindowMonths,
  };

  await db.$transaction(async (tx) => {
    // A second save for the same start date is a correction: it replaces that version instead of adding to it.
    await tx.commissionShare.deleteMany({ where: { clientId, effectiveFrom: input.effectiveFrom } });
    await tx.commissionShare.createMany({
      data: shares.map((s) => ({ ...s, clientId, effectiveFrom: input.effectiveFrom, createdById: actor.id })),
    });
    if (input.monthsBeforePortal !== undefined) {
      await tx.client.update({ where: { id: clientId }, data: { commissionMonthsBeforePortal: input.monthsBeforePortal } });
    }
    if (input.windowMonths !== undefined) {
      await tx.client.update({ where: { id: clientId }, data: { commissionWindowMonths: input.windowMonths } });
    }
  });
  await writeAudit({
    actorId: actor.id,
    action: "commission_split_set",
    entity: "Client",
    entityId: clientId,
    before,
    after: { shares, effectiveFrom: input.effectiveFrom, monthsBeforePortal: input.monthsBeforePortal ?? client.commissionMonthsBeforePortal, windowMonths: input.windowMonths === undefined ? client.commissionWindowMonths : input.windowMonths },
  });
  await recomputeClient(clientId);
  const slot = await db.aceSlot.findUnique({ where: { clientId }, select: { id: true } });
  if (slot) await postAceCommission(slot.id);
  return { ok: true };
}

export async function unassignedClients(): Promise<{ id: string; name: string; companyName: string | null; status: ClientStatus; stripeSubscriptionId: string | null }[]> {
  const assigned = await db.commissionShare.findMany({ distinct: ["clientId"], select: { clientId: true } });
  return db.client.findMany({
    where: { status: { not: "ENDED" }, id: { notIn: assigned.map((a) => a.clientId) } },
    select: { id: true, name: true, companyName: true, status: true, stripeSubscriptionId: true },
    orderBy: [{ companyName: { sort: "asc", nulls: "last" } }, { name: "asc" }],
  });
}

/**
 * Owners / Super Admin: puts every ACE client that has no commission owner yet under one executive at one rate.
 * Only ACE clients are touched. Each is done like a hand-made save on its page (same checks, audit entry and posting).
 */
export async function assignOwnerToAceClients(input: { executiveId: string; ratePercent: number; effectiveFrom: Date }): Promise<ActionResult<{ assigned: number; names: string[] }>> {
  const actor = await owner();
  if (!actor) return FORBIDDEN;
  const open = await unassignedClients();
  const ace = await db.client.findMany({ where: { id: { in: open.map((c) => c.id) }, type: "ACE" }, select: { id: true, name: true, companyName: true } });
  const names: string[] = [];
  for (const c of ace) {
    const r = await setClientCommission(c.id, { shares: [{ executiveId: input.executiveId, ratePercent: input.ratePercent }], effectiveFrom: input.effectiveFrom });
    if (!r.ok) return { ok: false, error: `${c.companyName || c.name}: ${r.error}${names.length ? ` (${names.length} done before this one)` : ""}` };
    names.push(c.companyName || c.name);
  }
  return { ok: true, assigned: names.length, names };
}

/**
 * Owners / Super Admin: paid months of a client's additional package that already earned commission before the
 * portal (each package has its own 12-month window). Records any commission now due on that package.
 */
export async function setPackageMonthsBeforePortal(subscriptionId: string, months: number): Promise<ActionResult> {
  let actor;
  try {
    actor = await requirePermission("commissions.markPaid");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "You don't have permission to do that." };
    throw e;
  }
  if (!Number.isInteger(months) || months < 0 || months > 12) return { ok: false, error: "Months already earned must be a whole number from 0 to 12." };
  const row = await db.clientSubscription.findUnique({ where: { stripeSubscriptionId: subscriptionId }, include: { client: true } });
  if (!row) return { ok: false, error: "Package not found. Refresh and try again." };
  if (row.client.stripeSubscriptionId === subscriptionId) return { ok: false, error: "This is the main package: set its months in the commission form above." };
  if (row.commissionMonthsBeforePortal === months) return { ok: true };
  await db.clientSubscription.update({ where: { id: row.id }, data: { commissionMonthsBeforePortal: months } });
  await writeAudit({ actorId: actor.id, action: "package_commission_months_set", entity: "Client", entityId: row.clientId, before: { subscriptionId, months: row.commissionMonthsBeforePortal }, after: { subscriptionId, months } });
  await recomputeClient(row.clientId);
  return { ok: true };
}

/** Rate check for a lead's commission people (a lead has no client type yet): affiliates must be exactly 10%. */
export async function affiliateRateProblem(shares: { executiveId: string; ratePercent: number }[]): Promise<string | null> {
  const affiliates = await db.executive.findMany({ where: { id: { in: shares.map((s) => s.executiveId) }, kind: "AFFILIATE" } });
  for (const a of affiliates) {
    const s = shares.find((x) => x.executiveId === a.id)!;
    if (Math.round(s.ratePercent * 100) !== AFFILIATE_RATE_BP) return `${a.name} is an affiliate: the rate must be exactly 10%.`;
  }
  return null;
}

/**
 * A client became an ACE client: affiliates don't earn on ACE, so their shares are removed (audited). Payments they
 * already earned while the client was Direct stay on their statements.
 */
export async function removeAffiliateShares(clientId: string, actorId: string | null): Promise<number> {
  const affiliateIds = (await db.executive.findMany({ where: { kind: "AFFILIATE" }, select: { id: true } })).map((e) => e.id);
  if (affiliateIds.length === 0) return 0;
  const del = await db.commissionShare.deleteMany({ where: { clientId, executiveId: { in: affiliateIds } } });
  if (del.count > 0) {
    await writeAudit({ actorId, action: "affiliate_removed_ace", entity: "Client", entityId: clientId, after: { removed: del.count } });
  }
  return del.count;
}

/** Owners: records where an affiliate's W-9 stands (for the 1099). */
export async function setExecutiveW9(executiveId: string, status: "NOT_REQUESTED" | "REQUESTED" | "RECEIVED", on: Date = new Date()): Promise<ActionResult> {
  const actor = await owner();
  if (!actor) return FORBIDDEN;
  if (!["NOT_REQUESTED", "REQUESTED", "RECEIVED"].includes(status)) return { ok: false, error: "Choose a W-9 status." };
  const e = await db.executive.findUnique({ where: { id: executiveId } });
  if (!e) return { ok: false, error: "Executive not found. Refresh and try again." };
  await db.executive.update({ where: { id: executiveId }, data: { w9Status: status, w9At: status === "NOT_REQUESTED" ? null : on } });
  await writeAudit({ actorId: actor.id, action: "executive_w9_set", entity: "Executive", entityId: executiveId, before: { status: e.w9Status }, after: { status } });
  return { ok: true };
}

/** Owners: makes someone an Affiliate or a Partner. An affiliate's existing shares must already be exactly 10% on direct clients. */
export async function setExecutiveKind(executiveId: string, kind: "PARTNER" | "AFFILIATE"): Promise<ActionResult> {
  const actor = await owner();
  if (!actor) return FORBIDDEN;
  const e = await db.executive.findUnique({ where: { id: executiveId } });
  if (!e) return { ok: false, error: "Executive not found. Refresh and try again." };
  if (kind === "AFFILIATE") {
    const shares = await db.commissionShare.findMany({ where: { executiveId } });
    if (shares.some((s) => s.rateBp !== AFFILIATE_RATE_BP)) return { ok: false, error: `${e.name} has commission at a rate other than 10%. Change those splits to 10% first.` };
    const onAce = await db.client.count({ where: { type: "ACE", id: { in: shares.map((s) => s.clientId) } } });
    if (onAce > 0) return { ok: false, error: `${e.name} is on ${onAce} ACE client(s). Affiliates can't earn on ACE clients: remove them from those first.` };
  }
  await db.executive.update({ where: { id: executiveId }, data: { kind } });
  await writeAudit({ actorId: actor.id, action: "executive_kind_set", entity: "Executive", entityId: executiveId, before: { kind: e.kind }, after: { kind } });
  return { ok: true };
}

/**
 * Owners / Super Admin: one package's commission terms in one go: how many paid months earn commission, and how
 * many it already earned before the portal (not counting payments the portal has seen). Subscriptions on the same
 * package share one window, so the months are kept on one of them and the others are zeroed.
 */
export async function setPackageCommissionTerms(
  subscriptionId: string,
  input: { windowMonths: number | null; monthsBefore: number },
): Promise<ActionResult> {
  const actor = await owner();
  if (!actor) return FORBIDDEN;
  if (input.windowMonths !== null && (!Number.isInteger(input.windowMonths) || input.windowMonths < 1 || input.windowMonths > 12)) {
    return { ok: false, error: "Months that earn commission must be a whole number from 1 to 12." };
  }
  if (!Number.isInteger(input.monthsBefore) || input.monthsBefore < 0 || input.monthsBefore > 12) {
    return { ok: false, error: "Months already earned must be a whole number from 0 to 12." };
  }
  const ref = await db.clientSubscription.findUnique({ where: { stripeSubscriptionId: subscriptionId } });
  const client = ref
    ? await db.client.findUnique({ where: { id: ref.clientId } })
    : await db.client.findUnique({ where: { stripeSubscriptionId: subscriptionId } });
  if (!client) return { ok: false, error: "Package not found. Refresh and try again." };
  const rows = await db.clientSubscription.findMany({ where: { clientId: client.id }, orderBy: { createdAt: "asc" } });
  const group = commissionGroup(client, subscriptionId, 0, groupSubsOf(client, rows));
  const members = rows.filter((r) => group.subscriptionIds.includes(r.stripeSubscriptionId) && r.stripeSubscriptionId !== client.stripeSubscriptionId);
  const before = { client: { months: client.commissionMonthsBeforePortal, window: client.commissionWindowMonths }, rows: rows.map((r) => ({ id: r.stripeSubscriptionId, months: r.commissionMonthsBeforePortal, window: r.commissionWindowMonths })) };

  await db.$transaction(async (tx) => {
    if (group.isMain) {
      await tx.client.update({ where: { id: client.id }, data: { commissionMonthsBeforePortal: input.monthsBefore, commissionWindowMonths: input.windowMonths } });
      for (const m of members) await tx.clientSubscription.update({ where: { id: m.id }, data: { commissionMonthsBeforePortal: 0, commissionWindowMonths: null } });
    } else {
      // Keep the terms on the live subscription if there is one.
      const keep = members.find((m) => !m.endedAt) ?? members[0];
      if (!keep) return;
      for (const m of members) {
        await tx.clientSubscription.update({
          where: { id: m.id },
          data: m.id === keep.id ? { commissionMonthsBeforePortal: input.monthsBefore, commissionWindowMonths: input.windowMonths } : { commissionMonthsBeforePortal: 0, commissionWindowMonths: null },
        });
      }
    }
  });
  await writeAudit({ actorId: actor.id, action: "package_commission_terms_set", entity: "Client", entityId: client.id, before, after: { subscriptionId, ...input, isMain: group.isMain } });
  await recomputeClient(client.id);
  return { ok: true };
}
