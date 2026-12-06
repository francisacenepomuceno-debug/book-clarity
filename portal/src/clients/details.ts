import type Stripe from "stripe";
import { db } from "@/lib/db";
import { can, ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { getStripe } from "@/stripe/client";
import type { ActionResult } from "@/billing/discounts";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type DetailsInput = { name: string; email: string; phone?: string | null; companyName?: string | null };

/**
 * Staff can fix a new client's details (typo in the email, wrong phone) while they are still onboarding. Once a client
 * has a Stripe account, their details are what Stripe bills and emails, so only Owners and the Super Admin change them.
 */
export function canEditDetails(role: Parameters<typeof can>[0], client: { stripeCustomerId: string | null }): boolean {
  return can(role, client.stripeCustomerId ? "ace.manage" : "onboarding.manage");
}

/**
 * Edits a client's contact person (name, email, phone) and company name. The contact belongs to the Stripe account, so
 * Stripe is updated first (otherwise the next sync would put the old details back) and every company on the same
 * Stripe account gets the same contact. The company name is this client's own. Nothing is sent: use "Resend link"
 * on the Onboarding page for a client who hasn't finished onboarding.
 */
export async function updateClientDetails(clientId: string, i: DetailsInput, stripe?: Pick<Stripe, "customers">): Promise<ActionResult<{ emailChanged: boolean }>> {
  let actor;
  try {
    actor = await requirePermission("onboarding.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "You don't have access to change client details." };
    throw e;
  }
  const c = await db.client.findUnique({ where: { id: clientId } });
  if (!c) return { ok: false, error: "Client not found." };
  if (!canEditDetails(actor.role, c)) return { ok: false, error: "Only Owners and the Super Admin can change the details of a client who is already set up in Stripe." };

  const name = i.name.trim().replace(/\s+/g, " ");
  const email = i.email.trim().toLowerCase();
  const phone = i.phone?.trim() || null;
  const companyName = i.companyName?.trim().replace(/\s+/g, " ") || null;
  if (!name) return { ok: false, error: "Enter the contact's name." };
  if (!EMAIL.test(email)) return { ok: false, error: "Enter a valid email address." };

  const contactChanged = name !== c.name || email !== (c.email ?? "") || phone !== c.phone;
  if (!contactChanged && companyName === c.companyName) return { ok: true, emailChanged: false };

  if (contactChanged && c.stripeCustomerId) {
    try {
      await (stripe ?? getStripe()).customers.update(c.stripeCustomerId, { name, email, phone: phone ?? "" });
    } catch (e) {
      return { ok: false, error: `Stripe wouldn't save the change, so nothing was changed: ${(e as Error).message}` };
    }
  }

  const sameContact = c.stripeCustomerId ? { stripeCustomerId: c.stripeCustomerId } : { id: c.id };
  await db.$transaction([
    ...(contactChanged ? [db.client.updateMany({ where: sameContact, data: { name, email, phone, ghlContactId: null } })] : []),
    db.client.update({ where: { id: c.id }, data: { companyName } }),
  ]);
  await writeAudit({
    actorId: actor.id,
    action: "client_details_changed",
    entity: "Client",
    entityId: c.id,
    before: { name: c.name, email: c.email, phone: c.phone, companyName: c.companyName },
    after: { name, email, phone, companyName },
  });
  return { ok: true, emailChanged: email !== (c.email ?? "") };
}
