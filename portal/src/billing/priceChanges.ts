import { db } from "@/lib/db";
import { getStripe } from "@/stripe/client";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { startOfDayIn } from "@/domain/commission";
import { PRICE_CHANGE_WINDOW_DAYS, PRICE_NOTICE_DAYS } from "@/domain/priceChange";
import { formatUsd } from "@/lib/money";
import type { ActionResult } from "@/billing/discounts";

const TZ = process.env.BUSINESS_TZ ?? "America/New_York";
const DAY = 86400_000;
const FORBIDDEN = { ok: false as const, error: "Only Owners and the Super Admin can change package prices." };
const fmtDay = (d: Date) => d.toLocaleDateString("en-US", { timeZone: TZ, year: "numeric", month: "long", day: "numeric" });
const todayKey = (now: Date) => now.toLocaleDateString("en-CA", { timeZone: TZ });

async function owner() {
  try {
    return await requirePermission("ace.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return null;
    throw e;
  }
}

/** The change still running for a package (scheduled, or started less than the move window ago). */
export async function currentPriceChange(packageId: string, now: Date = new Date()) {
  return db.priceChange.findFirst({
    where: { packageId, cancelledAt: null, effectiveAt: { gt: new Date(now.getTime() - PRICE_CHANGE_WINDOW_DAYS * DAY) } },
    orderBy: { createdAt: "desc" },
    include: { moves: true },
  });
}

/**
 * Owners / Super Admin: schedule a package price increase.
 * New clients pay the new price from the start date (the package switches then). Current clients are not emailed or
 * moved: their prices are changed by hand. The new Stripe price is created now, on the same product as the current one.
 */
export async function schedulePriceIncrease(
  i: { packageId: string; newMonthlyCents: number; startsOn: string },
  now: Date = new Date(),
): Promise<ActionResult<{ priceChangeId: string }>> {
  const actor = await owner();
  if (!actor) return FORBIDDEN;
  const pkg = await db.package.findUnique({ where: { id: i.packageId } });
  if (!pkg) return { ok: false, error: "Package not found." };
  if (pkg.isCustom) return { ok: false, error: "Custom packages are priced per client, so they have no list price to change." };
  if (!pkg.stripePriceId) return { ok: false, error: `Add the ${pkg.name} package's Stripe price first.` };
  if (!Number.isInteger(i.newMonthlyCents) || i.newMonthlyCents <= 0) return { ok: false, error: "Enter the new monthly price." };
  if (i.newMonthlyCents === pkg.monthlyPriceCents) return { ok: false, error: `${pkg.name} is already ${formatUsd(pkg.monthlyPriceCents)}/month.` };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.startsOn)) return { ok: false, error: "Choose the date the new price starts." };
  const effectiveAt = startOfDayIn(i.startsOn, TZ);
  const earliest = startOfDayIn(todayKey(new Date(now.getTime() + PRICE_NOTICE_DAYS * DAY)), TZ);
  if (Number.isNaN(effectiveAt.getTime()) || effectiveAt < earliest) {
    return { ok: false, error: `The start date must be at least ${PRICE_NOTICE_DAYS} days away (${fmtDay(earliest)} or later), so there is time to set it up.` };
  }
  if (await currentPriceChange(pkg.id, now)) return { ok: false, error: `${pkg.name} already has a price change in progress. Cancel it first to schedule a different one.` };

  const stripe = getStripe();
  const old = await stripe.prices.retrieve(pkg.stripePriceId);
  const product = typeof old.product === "string" ? old.product : old.product.id;
  const price = await stripe.prices.create(
    {
      product,
      currency: old.currency,
      unit_amount: i.newMonthlyCents,
      recurring: { interval: old.recurring?.interval ?? "month", interval_count: old.recurring?.interval_count ?? 1 },
      nickname: `${pkg.name} from ${i.startsOn}`,
      metadata: { bc_package_id: pkg.id, bc_starts_on: i.startsOn },
    },
    { idempotencyKey: `bc-price-change-${pkg.id}-${i.newMonthlyCents}-${i.startsOn}` },
  );
  const change = await db.priceChange.create({
    data: {
      packageId: pkg.id,
      oldMonthlyCents: pkg.monthlyPriceCents,
      newMonthlyCents: i.newMonthlyCents,
      oldStripePriceId: pkg.stripePriceId,
      newStripePriceId: price.id,
      effectiveAt,
      createdById: actor.id,
    },
  });
  await writeAudit({ actorId: actor.id, action: "price_change_scheduled", entity: "Package", entityId: pkg.id, after: change });
  return { ok: true, priceChangeId: change.id };
}

/** Owners / Super Admin: cancel a scheduled increase, as long as the package hasn't switched to the new price yet. */
export async function cancelPriceIncrease(priceChangeId: string, now: Date = new Date()): Promise<ActionResult> {
  const actor = await owner();
  if (!actor) return FORBIDDEN;
  const c = await db.priceChange.findUnique({ where: { id: priceChangeId }, include: { moves: true } });
  if (!c || c.cancelledAt) return { ok: false, error: "This price change isn't scheduled." };
  if (c.packageSwitchedAt || c.moves.length > 0) {
    return { ok: false, error: "This price change has already started (the package is on the new price), so it can't be cancelled here." };
  }
  await db.priceChange.update({ where: { id: c.id }, data: { cancelledAt: now, cancelledById: actor.id } });
  await writeAudit({ actorId: actor.id, action: "price_change_cancelled", entity: "Package", entityId: c.packageId, before: c });
  return { ok: true };
}

/**
 * Daily: on the start date of each price change the package itself switches (list price and Stripe price), so NEW
 * clients get the new price. Current clients are never emailed and never moved by this: their prices are set by hand
 * (Stripe) and by the price sheet that was sent to them.
 */
export async function runPriceChanges(now: Date = new Date()) {
  const changes = await db.priceChange.findMany({
    where: { cancelledAt: null, packageSwitchedAt: null, effectiveAt: { lte: now, gt: new Date(now.getTime() - PRICE_CHANGE_WINDOW_DAYS * DAY) } },
    include: { package: true },
  });
  const counts = { switched: 0 };
  for (const change of changes) {
    const before = change.package;
    await db.package.update({ where: { id: change.packageId }, data: { monthlyPriceCents: change.newMonthlyCents, stripePriceId: change.newStripePriceId } });
    await db.priceChange.update({ where: { id: change.id }, data: { packageSwitchedAt: now } });
    await writeAudit({ actorId: null, action: "package_price_switched", entity: "Package", entityId: change.packageId, before, after: { monthlyPriceCents: change.newMonthlyCents, stripePriceId: change.newStripePriceId } });
    counts.switched++;
  }
  return counts;
}
