import type Stripe from "stripe";
import { db } from "@/lib/db";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { getStripe } from "@/stripe/client";
import { matchPackage, type PriceItem } from "@/domain/packageMatch";
import { addToPipeline } from "@/onboarding/manual";
import { findPaidOnboardingFee } from "@/onboarding/priorPayment";
import type { ActionResult } from "@/billing/discounts";

const CUSTOMER_ID = /^cus_[A-Za-z0-9]+$/;

/** The packages a customer is (or is scheduled to be) on in Stripe: live subscriptions and subscription schedules. */
async function stripePriceItems(stripe: Stripe, customer: string): Promise<PriceItem[]> {
  const priceIds: string[] = [];
  const subs = await stripe.subscriptions.list({ customer, status: "all", limit: 20 });
  for (const s of subs.data) for (const i of s.items.data) priceIds.push(i.price.id);
  const schedules = await stripe.subscriptionSchedules.list({ customer, limit: 10 });
  for (const sc of schedules.data) {
    if (sc.status === "canceled" || sc.status === "released" || sc.status === "completed") continue;
    for (const ph of sc.phases) for (const i of ph.items) priceIds.push(typeof i.price === "string" ? i.price : i.price.id);
  }
  const items: PriceItem[] = [];
  for (const priceId of [...new Set(priceIds)]) {
    const price = await stripe.prices.retrieve(priceId, { expand: ["product"] });
    const product = price.product as Stripe.Product | Stripe.DeletedProduct | string;
    items.push({ priceId, productName: typeof product === "object" && "name" in product ? product.name : "" });
  }
  return items;
}

/**
 * Staff (Owners, Super Admin): adds a client who already exists in Stripe but has no live subscription yet (for example a
 * subscription scheduled to start later, onboarding fee already paid) and puts them in the onboarding pipeline as
 * "Not started". The client is linked to the Stripe customer, so the subscription attaches to this same client
 * when it starts. Contact details and the package come from Stripe. Nothing is sent to the client.
 */
export async function addClientFromStripe(customerIdInput: string): Promise<ActionResult<{ clientId: string; onboardingId: string; name: string }>> {
  let actorId: string;
  try {
    actorId = (await requirePermission("discounts.apply")).id;
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "Only the Super Admin and Owners can add a client from Stripe." };
    throw e;
  }
  const customerId = customerIdInput.trim();
  if (!CUSTOMER_ID.test(customerId)) return { ok: false, error: "Enter the Stripe customer ID (it starts with cus_)." };
  const existing = await db.client.findFirst({ where: { stripeCustomerId: customerId }, select: { name: true } });
  if (existing) return { ok: false, error: `${existing.name} is already in the portal for this Stripe customer.` };

  const stripe = getStripe();
  let customer: Stripe.Customer | Stripe.DeletedCustomer;
  try {
    customer = await stripe.customers.retrieve(customerId);
  } catch {
    return { ok: false, error: "Stripe has no customer with that ID." };
  }
  if (customer.deleted) return { ok: false, error: "That Stripe customer was deleted." };

  const packages = await db.package.findMany({ where: { active: true }, select: { id: true, name: true, stripePriceId: true } });
  const packageId = matchPackage(await stripePriceItems(stripe, customerId), packages);
  const name = customer.name?.trim() || customer.email || customerId;
  const client = await db.client.create({
    data: { name, email: customer.email?.trim().toLowerCase() || null, phone: customer.phone || null, stripeCustomerId: customerId, type: "DIRECT", status: "ONBOARDING", packageId },
  });
  const added = await addToPipeline(client.id);
  if (!added.ok) {
    await db.client.delete({ where: { id: client.id } });
    return { ok: false, error: added.error };
  }
  await writeAudit({ actorId, action: "client_added_from_stripe", entity: "Client", entityId: client.id, after: { stripeCustomerId: customerId, packageId } });
  // Onboarding fee already paid in Stripe (an invoice sent by hand): record it, so the payment step isn't left open for
  // the client to pay again.
  const prior = await findPaidOnboardingFee(stripe, customerId, added.onboardingId).catch(() => null);
  if (prior) {
    await db.onboarding.update({ where: { id: added.onboardingId }, data: { feePaidAt: prior.paidAt, feeSubmittedAt: prior.paidAt, feeInvoiceId: prior.invoiceId } });
    await writeAudit({ actorId, action: "onboarding_fee_already_paid", entity: "Onboarding", entityId: added.onboardingId, after: { invoiceId: prior.invoiceId, amountCents: prior.amountCents, paidAt: prior.paidAt } });
  }
  return { ok: true, clientId: client.id, onboardingId: added.onboardingId, name };
}
