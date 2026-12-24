import type { Invoice, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import {
  clawbackLines,
  earnedLines,
  monthOf,
  nextMonth,
  packagePaidCents,
  splitAt,
  windowMonthsFor,
} from "@/domain/commission";

const tz = () => process.env.BUSINESS_TZ ?? "America/New_York";

type Tx = Prisma.TransactionClient;

/** Serialises ledger writes and statement payouts for one executive (transaction-scoped Postgres lock). */
export async function lockExecutive(tx: Tx, executiveId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${executiveId}))`;
}

/** The month an entry posts to: its own month, unless that executive already has a paid statement for it or later. */
export async function postingMonthFor(executiveId: string, eventMonth: string, tx: Tx = db): Promise<string> {
  const latestPaid = await tx.commissionStatement.findFirst({
    where: { executiveId, status: "PAID" },
    orderBy: { month: "desc" },
    select: { month: true },
  });
  if (!latestPaid || eventMonth > latestPaid.month) return eventMonth;
  return nextMonth(latestPaid.month);
}

/**
 * The commission window an invoice belongs to. A client can pay for several packages, each its own Stripe
 * subscription; each has its own window (owner, 2026-11-22):
 * - the main subscription (the client's bookkeeping package): 12 paid months for Direct clients, 6 after the ACE
 *   months for ACE clients, less the months already earned before the portal;
 * - any other package: its own 12 paid months from its first payment, unless that package's window is set otherwise.
 * Invoices with no subscription recorded (older rows) count as the main one.
 */
export type GroupSub = { subscriptionId: string; packageId: string | null; monthsBefore: number; windowMonths: number | null };

/** The client's subscriptions in the shape commissionGroup needs (the main one falls back to the client's package). */
export function groupSubsOf(
  client: { stripeSubscriptionId: string | null; packageId: string | null },
  rows: { stripeSubscriptionId: string; packageId: string | null; commissionMonthsBeforePortal: number; commissionWindowMonths?: number | null }[],
): GroupSub[] {
  return rows.map((r) => ({
    subscriptionId: r.stripeSubscriptionId,
    packageId: r.packageId ?? (r.stripeSubscriptionId === client.stripeSubscriptionId ? client.packageId : null),
    monthsBefore: r.commissionMonthsBeforePortal,
    windowMonths: r.commissionWindowMonths ?? null,
  }));
}

export function commissionGroup(
  client: { type: "DIRECT" | "ACE"; stripeSubscriptionId: string | null; commissionMonthsBeforePortal: number; commissionWindowMonths?: number | null },
  subscriptionId: string | null,
  /** For another package: its own paid months already earned before the portal (used when `subs` isn't given). */
  packageMonthsBefore = 0,
  /**
   * All the client's subscriptions. Subscriptions on the same package (an ended one and the restart that replaced it)
   * are one package and share one window (owner, 2026-12-17).
   */
  subs: GroupSub[] = [],
) {
  const mainId = client.stripeSubscriptionId;
  const isMainSelf = !subscriptionId || !mainId || subscriptionId === mainId;
  const self = subs.find((x) => x.subscriptionId === (isMainSelf ? mainId : subscriptionId));
  const siblings = self?.packageId ? subs.filter((x) => x.packageId === self.packageId) : [];
  if (siblings.length > 1) {
    const ids = siblings.map((x) => x.subscriptionId);
    const isMain = isMainSelf || (!!mainId && ids.includes(mainId));
    return {
      isMain,
      // The main package follows the client's setting (Direct 12, ACE 6); another package has its own, 12 unless set.
      windowMonths: isMain ? windowMonthsFor(client) : siblings.find((x) => x.windowMonths != null)?.windowMonths ?? 12,
      monthsBefore: (isMain ? client.commissionMonthsBeforePortal : 0) + siblings.filter((x) => x.subscriptionId !== mainId).reduce((n, x) => n + x.monthsBefore, 0),
      subscriptionIds: ids,
      invoiceWhere: (isMain
        ? { OR: [{ stripeSubscriptionId: null }, { stripeSubscriptionId: { in: ids } }] }
        : { stripeSubscriptionId: { in: ids } }) as Prisma.InvoiceWhereInput,
    };
  }
  if (isMainSelf) {
    return {
      isMain: true,
      windowMonths: windowMonthsFor(client),
      monthsBefore: client.commissionMonthsBeforePortal,
      subscriptionIds: mainId ? [mainId] : [],
      // No main subscription known: every invoice counts as the main package.
      invoiceWhere: (mainId
        ? { OR: [{ stripeSubscriptionId: null }, { stripeSubscriptionId: mainId }] }
        : {}) as Prisma.InvoiceWhereInput,
    };
  }
  return {
    isMain: false,
    windowMonths: self?.windowMonths ?? 12,
    monthsBefore: self ? self.monthsBefore : packageMonthsBefore,
    subscriptionIds: [subscriptionId!],
    invoiceWhere: { stripeSubscriptionId: subscriptionId } as Prisma.InvoiceWhereInput,
  };
}

const isEarlier = (a: Invoice, b: Invoice) =>
  a.paidAt!.getTime() < b.paidAt!.getTime() || (a.paidAt!.getTime() === b.paidAt!.getTime() && a.id < b.id);

/**
 * Records commission for one cleared subscription payment. Returns the number of new ledger lines.
 * One set of lines per invoice: once an invoice has earned, later split changes never add to it.
 * Runs under the client's lock so the window (12 paid months) can't be overfilled by concurrent or late payments.
 */
export async function recordPaymentCommission(invoiceRowId: string): Promise<number> {
  const first = await db.invoice.findUnique({ where: { id: invoiceRowId }, select: { clientId: true } });
  if (!first?.clientId) return 0;
  const clientId = first.clientId;

  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"client:" + clientId}))`;
    const inv = await tx.invoice.findUnique({ where: { id: invoiceRowId } });
    // History copied in by the backfill is already covered by "months before the portal".
    if (!inv || inv.backfilled || inv.kind !== "SUBSCRIPTION" || inv.status !== "paid" || !inv.paidAt) return 0;
    if (await tx.commissionEntry.count({ where: { invoiceId: inv.id, kind: "EARNED" } })) return 0;

    const client = await tx.client.findUniqueOrThrow({ where: { id: clientId } });
    const base = packagePaidCents(inv);
    if (base <= 0) return 0;

    let split = splitAt(await tx.commissionShare.findMany({ where: { clientId } }), inv.paidAt);
    // Affiliates never earn on ACE clients (also enforced when the split is set).
    if (client.type === "ACE" && split.length) {
      const aff = new Set((await tx.executive.findMany({ where: { id: { in: split.map((x) => x.executiveId) }, kind: "AFFILIATE" }, select: { id: true } })).map((e) => e.id));
      split = split.filter((x) => !aff.has(x.executiveId));
    }
    if (split.length === 0) return 0;

    // Each package (Stripe subscription) has its own commission window (owner, 2026-11-22).
    const subRows = await tx.clientSubscription.findMany({ where: { clientId } });
    const group = commissionGroup(client, inv.stripeSubscriptionId, 0, groupSubsOf(client, subRows));
    const windowMonths = group.windowMonths;
    const groupInvoiceIds = (await tx.invoice.findMany({ where: { clientId, ...group.invoiceWhere }, select: { id: true } })).map((i) => i.id);
    // Hard cap: months earned before the portal + invoices that have already earned.
    const earnedInvoices = await tx.commissionEntry.findMany({
      where: { clientId, kind: "EARNED", invoiceId: { in: groupInvoiceIds } },
      distinct: ["invoiceId"],
      select: { invoiceId: true },
    });
    if (group.monthsBefore + earnedInvoices.length >= windowMonths) return 0;

    // Which paid month this is (chronological): months before the portal + earlier paid months with a package amount.
    const paid = await tx.invoice.findMany({ where: { clientId, kind: "SUBSCRIPTION", status: "paid", paidAt: { not: null }, backfilled: false, ...group.invoiceWhere } });
    const earlier = paid.filter((p) => p.id !== inv.id && packagePaidCents(p) > 0 && isEarlier(p, inv)).length;
    const paidIndex = group.monthsBefore + earlier + 1;

    const lines = earnedLines({ baseCents: base, paidIndex, windowMonths, split });
    if (lines.length === 0) return 0;

    return postEntries(
      tx,
      monthOf(inv.paidAt, tz()),
      lines.map((l) => ({
        executiveId: l.executiveId,
        clientId,
        invoiceId: inv.id,
        kind: "EARNED" as const,
        windowIndex: paidIndex,
        baseCents: base,
        rateBp: l.rateBp,
        amountCents: l.amountCents,
        occurredAt: inv.paidAt!,
      })),
    );
  });
}

export type UnearnedPayment = {
  invoiceId: string;
  stripeInvoiceId: string;
  paidAt: Date;
  amountCents: number;
  reason: string;
  /** Why: "history" and "ready" can be fixed by counting the payment; the others need a change to the owner or fees. */
  code: "history" | "zero" | "no_owner" | "owner_late" | "window_full" | "ready";
};

/**
 * Explains why recent paid subscription bills haven't earned commission: the same checks recordPaymentCommission makes,
 * in the same order, but reporting the first one that stops it. Read-only.
 */
export async function explainUnearnedPayments(clientId: string, limit = 6): Promise<UnearnedPayment[]> {
  const client = await db.client.findUnique({ where: { id: clientId } });
  if (!client) return [];
  const [invoices, shares, entries] = await Promise.all([
    db.invoice.findMany({ where: { clientId, kind: "SUBSCRIPTION", status: "paid", paidAt: { not: null } }, orderBy: { paidAt: "desc" }, take: limit }),
    db.commissionShare.findMany({ where: { clientId } }),
    db.commissionEntry.findMany({ where: { clientId, kind: "EARNED" }, select: { invoiceId: true } }),
  ]);
  const earned = new Set(entries.map((e) => e.invoiceId));
  const day = (d: Date) => d.toLocaleDateString("en-US", { timeZone: tz(), month: "short", day: "numeric", year: "numeric" });
  const out: UnearnedPayment[] = [];
  for (const inv of invoices) {
    if (earned.has(inv.id)) continue;
    const paidAt = inv.paidAt!;
    let reason: string | null = null;
    let code: UnearnedPayment["code"] = "ready";
    if (inv.backfilled) {
      code = "history";
      reason = "Counted as history (copied in from before the portal), so it earns no commission. Those months are covered by “months already earned”.";
    } else if (packagePaidCents(inv) <= 0) {
      code = "zero";
      reason = "The package amount is $0 once the card fee, onboarding fee and tax are taken out.";
    } else if (shares.length === 0) {
      code = "no_owner";
      reason = "No commission owner is set for this client.";
    } else if (splitAt(shares, paidAt).length === 0) {
      code = "owner_late";
      const first = new Date(Math.min(...shares.map((x) => x.effectiveFrom.getTime())));
      reason = `The commission owner starts ${day(first)}, after this payment (${day(paidAt)}). Change the start date to include it.`;
    } else {
      const group = commissionGroup(client, inv.stripeSubscriptionId, 0, groupSubsOf(client, await db.clientSubscription.findMany({ where: { clientId } })));
      const groupIds = (await db.invoice.findMany({ where: { clientId, ...group.invoiceWhere }, select: { id: true } })).map((i) => i.id);
      const done = new Set(
        (await db.commissionEntry.findMany({ where: { clientId, kind: "EARNED", invoiceId: { in: groupIds } }, select: { invoiceId: true } })).map((e) => e.invoiceId),
      ).size;
      const full = group.monthsBefore + done >= group.windowMonths;
      if (full) code = "window_full";
      reason = full
        ? `All ${group.windowMonths} commission months are already earned.`
        : "Nothing is blocking it. It will post the next time the portal re-checks Stripe (daily).";
    }
    out.push({ invoiceId: inv.id, stripeInvoiceId: inv.stripeInvoiceId, paidAt, amountCents: inv.amountPaidCents, reason, code });
  }
  return out;
}

/** Claws back commission for a refund on an invoice, proportionally and at most what was earned. */
export async function recordRefundClawback(
  invoiceRowId: string,
  refund: { refundKey: string; packageCents: number; at?: Date },
): Promise<number> {
  const inv = await db.invoice.findUnique({ where: { id: invoiceRowId } });
  if (!inv?.clientId) return 0;
  const existing = await db.commissionEntry.findMany({ where: { invoiceId: inv.id } });
  const originals = existing.filter((e) => e.kind === "EARNED");
  if (originals.length === 0 || existing.some((e) => e.kind === "CLAWBACK" && e.refundKey === refund.refundKey)) return 0;

  const alreadyClawedByExec: Record<string, number> = {};
  for (const e of existing.filter((x) => x.kind === "CLAWBACK")) {
    alreadyClawedByExec[e.executiveId] = (alreadyClawedByExec[e.executiveId] ?? 0) - e.amountCents;
  }
  const lines = clawbackLines({
    originals,
    refundPackageCents: refund.packageCents,
    invoicePackageCents: originals[0].baseCents,
    alreadyClawedByExec,
  });
  if (lines.length === 0) return 0;

  const at = refund.at ?? new Date();
  return db.$transaction((tx) =>
    postEntries(
    tx,
    monthOf(at, tz()),
    lines.map((l) => ({
      executiveId: l.executiveId,
      clientId: inv.clientId!,
      invoiceId: inv.id,
      kind: "CLAWBACK" as const,
      refundKey: refund.refundKey,
      baseCents: -refund.packageCents,
      rateBp: l.rateBp,
      amountCents: l.amountCents,
      occurredAt: at,
    })),
    ),
  );
}

/** Writes ledger lines inside `tx`, under each executive's lock so a statement can't be frozen mid-write. Idempotent. */
async function postEntries(tx: Tx, eventMonth: string, lines: Omit<Prisma.CommissionEntryCreateManyInput, "month">[]): Promise<number> {
  let created = 0;
  for (const line of [...lines].sort((a, b) => a.executiveId.localeCompare(b.executiveId))) {
    await lockExecutive(tx, line.executiveId);
    const month = await postingMonthFor(line.executiveId, eventMonth, tx);
    created += (await tx.commissionEntry.createMany({ data: [{ ...line, month }], skipDuplicates: true })).count;
  }
  return created;
}

/** Re-runs commission for all of a client's paid invoices (idempotent). Used after a split is set or changed. */
export async function recomputeClient(clientId: string): Promise<number> {
  const paid = await db.invoice.findMany({
    where: { clientId, kind: "SUBSCRIPTION", status: "paid", paidAt: { not: null } },
    orderBy: [{ paidAt: "asc" }, { id: "asc" }],
  });
  let created = 0;
  for (const inv of paid) created += await recordPaymentCommission(inv.id);
  return created;
}

/**
 * Re-does a client's commission in months not yet paid: their payment lines there are removed and posted again with
 * the client's current split and months already earned. Paid months are never touched. Used by the commission
 * import, so a corrected file fixes lines an earlier import posted.
 */
export async function recalculateOpenCommission(clientId: string): Promise<number> {
  const paidStatements = await db.commissionStatement.findMany({ where: { status: "PAID" }, select: { executiveId: true, month: true } });
  const paidKey = new Set(paidStatements.map((s) => `${s.executiveId}|${s.month}`));
  const lines = await db.commissionEntry.findMany({ where: { clientId, kind: "EARNED" }, select: { id: true, executiveId: true, month: true, invoiceId: true } });
  const open = lines.filter((l) => !paidKey.has(`${l.executiveId}|${l.month}`));
  // An invoice with a line in a paid month stays as it is (all its lines), so nothing is paid twice.
  const lockedInvoices = new Set(lines.filter((l) => paidKey.has(`${l.executiveId}|${l.month}`)).map((l) => l.invoiceId));
  const remove = open.filter((l) => !lockedInvoices.has(l.invoiceId)).map((l) => l.id);
  if (remove.length) await db.commissionEntry.deleteMany({ where: { id: { in: remove } } });
  return recomputeClient(clientId);
}

/**
 * Safety net run daily: a recent paid monthly bill that earned no commission (the portal saw the payment before the
 * commission owner was set, or posting failed once) is posted now. Idempotent, and only looks at the last `days` days
 * so older payments that were set aside on purpose stay as they are. Bills copied in as history are never touched.
 */
export async function postMissedCommissions(now: Date = new Date(), days = 45): Promise<{ checked: number; posted: number }> {
  const since = new Date(now.getTime() - days * 86400_000);
  const recent = await db.invoice.findMany({
    where: { kind: "SUBSCRIPTION", status: "paid", backfilled: false, clientId: { not: null }, paidAt: { gte: since } },
    orderBy: [{ paidAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  const earned = new Set((await db.commissionEntry.findMany({ where: { kind: "EARNED", invoiceId: { in: recent.map((i) => i.id) } }, select: { invoiceId: true } })).map((e) => e.invoiceId));
  const missed = recent.filter((i) => !earned.has(i.id));
  let posted = 0;
  for (const inv of missed) {
    try {
      posted += await recordPaymentCommission(inv.id);
    } catch (e) {
      console.error(`[commission-retry] ${inv.id}:`, (e as Error).message);
    }
  }
  return { checked: missed.length, posted };
}
