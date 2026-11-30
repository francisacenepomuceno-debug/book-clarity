import type { Package } from "@prisma/client";
import { db } from "@/lib/db";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import type { ActionResult } from "@/billing/discounts";
import { getStripe } from "@/stripe/client";

/** Idempotency keys keep a double-click from creating duplicates. */
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Creates the Stripe product and its monthly price for a package; returns the price id. */
export async function createStripePriceFor(p: { id?: string; name: string; monthlyPriceCents: number }): Promise<string> {
  const stripe = getStripe();
  const key = `bc-pkg-${p.id ?? slug(p.name)}-${p.monthlyPriceCents}`;
  const product = await stripe.products.create({ name: p.name, metadata: { bc_package: "1" } }, { idempotencyKey: `${key}-product` });
  const price = await stripe.prices.create(
    { product: product.id, currency: "usd", unit_amount: p.monthlyPriceCents, recurring: { interval: "month" }, nickname: p.name, metadata: { bc_package: "1" } },
    { idempotencyKey: `${key}-price` },
  );
  return price.id;
}

export async function listPackages(): Promise<Package[]> {
  return db.package.findMany({ orderBy: [{ active: "desc" }, { monthlyPriceCents: "asc" }, { name: "asc" }] });
}

/** Owners keep the package price list (monthly list price drives ACE commission, spec Q1). */
export async function savePackage(i: {
  id?: string;
  name: string;
  monthlyPriceCents: number;
  onboardingFeeCents: number;
  isCustom: boolean;
  stripePriceId?: string | null;
}): Promise<ActionResult<{ packageId: string }>> {
  let actor;
  try {
    actor = await requirePermission("ace.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "You don't have permission to do that." };
    throw e;
  }
  const name = i.name.trim();
  if (!name) return { ok: false, error: "Enter a package name." };
  if (!Number.isInteger(i.monthlyPriceCents) || i.monthlyPriceCents < 0 || (!i.isCustom && i.monthlyPriceCents === 0)) {
    return { ok: false, error: "Enter the monthly price (only a Custom package can be $0; its price is set per client)." };
  }
  if (!Number.isInteger(i.onboardingFeeCents) || i.onboardingFeeCents < 0) return { ok: false, error: "Enter the onboarding fee." };
  const before = i.id ? await db.package.findUnique({ where: { id: i.id } }) : null;
  // A blank price id means "set it up for me": create the Stripe product and price (needs the Stripe key). An existing price is
  // never replaced here (Stripe prices can't be edited; price changes go through the scheduled price-change flow).
  let stripePriceId = i.stripePriceId?.trim() || before?.stripePriceId || null;
  if (!stripePriceId && process.env.STRIPE_SECRET_KEY) {
    try {
      stripePriceId = await createStripePriceFor({ id: i.id, name, monthlyPriceCents: i.monthlyPriceCents });
    } catch (e) {
      return { ok: false, error: `Couldn't create the product in Stripe: ${e instanceof Error ? e.message : "unknown error"}. Nothing was saved.` };
    }
  }
  const data = {
    name,
    monthlyPriceCents: i.monthlyPriceCents,
    onboardingFeeCents: i.onboardingFeeCents,
    isCustom: i.isCustom,
    stripePriceId,
  };
  const saved = i.id ? await db.package.update({ where: { id: i.id }, data }) : await db.package.create({ data });
  await writeAudit({ actorId: actor.id, action: "package_saved", entity: "Package", entityId: saved.id, before, after: saved });
  return { ok: true, packageId: saved.id };
}
