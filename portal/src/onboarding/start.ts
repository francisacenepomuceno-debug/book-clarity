import { assignSlot } from "@/ace/slots";
import { db } from "@/lib/db";
import { can, ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { signLink, verifyLink, linkExpired, EXPIRED_LINK_MESSAGE } from "@/lib/links";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { baseUrl } from "@/notify/payments";
import type { ActionResult } from "@/billing/discounts";
import { randomUUID } from "node:crypto";
import { nextStep } from "@/domain/onboarding";

const PURPOSE = "onboarding";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const onboardingLink = (onboardingId: string, base: string = baseUrl()) => `${base}/onboard/${signLink(PURPOSE, onboardingId)}`;
export const onboardingIdFromToken = (token: string) => verifyLink(PURPOSE, token);
export const onboardingLinkExpired = (token: string) => linkExpired(PURPOSE, token);

export type StartInput = {
  /** The contact person. */
  name: string;
  /** The client's business; optional (the client confirms it in their details). */
  companyName?: string | null;
  email: string;
  phone?: string | null;
  type: "DIRECT" | "ACE";
  packageId?: string | null;
  /** Custom packages only: the client's monthly price. */
  customMonthlyCents?: number | null;
  /** Overrides the package's onboarding fee. */
  onboardingFeeCents?: number | null;
  /** ACE only: puts the client in a slot of this batch (needs the ACE permission). The 6 prepaid months start on `startOn`. */
  aceSlot?: { batchId: string; startOn: string } | null;
};

/** Package pricing for one client: the list price, or the per-client price for a Custom package. */
export function pricingFor(pkg: { monthlyPriceCents: number; onboardingFeeCents: number; isCustom: boolean }, custom?: number | null, fee?: number | null) {
  const monthlyCents = pkg.isCustom ? custom ?? 0 : pkg.monthlyPriceCents;
  return { monthlyCents, onboardingFeeCents: fee ?? pkg.onboardingFeeCents };
}

/**
 * Staff (Admins, Owners): adds a new client and sends them their onboarding link.
 * Commission and discounts are not set here; Owners set them on the client page (D1).
 */
export async function startOnboarding(i: StartInput): Promise<ActionResult<{ onboardingId: string; clientId: string; url: string }>> {
  const actor = await requirePermission("onboarding.manage");
  const name = i.name.trim().replace(/\s+/g, " ");
  const companyName = i.companyName?.trim().replace(/\s+/g, " ") || null;
  const email = i.email.trim().toLowerCase();
  if (!name) return { ok: false, error: "Enter the contact's name." };
  if (!EMAIL.test(email)) return { ok: false, error: "Enter a valid email address." };
  if (i.onboardingFeeCents != null && (!Number.isInteger(i.onboardingFeeCents) || i.onboardingFeeCents < 0)) return { ok: false, error: "Enter a valid onboarding fee." };
  // A changed fee or a custom price is effectively a discount: Owners only (D1).
  if ((i.onboardingFeeCents != null || i.customMonthlyCents != null) && !can(actor.role, "discounts.apply")) {
    return { ok: false, error: "Only Owners can set a custom price or onboarding fee. Leave those blank, or ask an Owner." };
  }
  if (i.type === "ACE" && !i.packageId) return { ok: false, error: "Choose the ACE client's package (from their ACE slot)." };
  if (i.aceSlot && i.type !== "ACE") return { ok: false, error: "Only ACE clients go in an ACE slot." };
  if (i.aceSlot && !can(actor.role, "ace.manage")) return { ok: false, error: "Only the Super Admin and Owners can put a client in an ACE slot. Leave the batch empty and ask an Owner to assign the slot." };

  let pricing: { monthlyCents: number; onboardingFeeCents: number } | null = null;
  if (i.packageId) {
    const pkg = await db.package.findUnique({ where: { id: i.packageId } });
    if (!pkg || !pkg.active) return { ok: false, error: "Choose an active package." };
    pricing = pricingFor(pkg, i.customMonthlyCents, i.onboardingFeeCents);
    if (pricing.monthlyCents <= 0) return { ok: false, error: "Enter the monthly price for this Custom package." };
    if (i.type === "DIRECT" && !pkg.stripePriceId) return { ok: false, error: "Link this package to its Stripe price on the Packages page first, or the client can't be billed monthly." };
  }

  const { client, onboarding } = await db.$transaction(async (tx) => {
    const client = await tx.client.create({
      data: { name, companyName, email, phone: i.phone?.trim() || null, type: i.type, status: "ONBOARDING", packageId: i.packageId ?? null },
    });
    const onboarding = await tx.onboarding.create({
      data: { clientId: client.id, clientStartedAt: new Date(), packageId: i.packageId ?? null, ...(pricing ?? { onboardingFeeCents: i.onboardingFeeCents ?? null }), createdById: actor.id },
    });
    return { client, onboarding };
  });
  // ACE: take the slot before anything is sent. If the batch has no open slot (or the date is wrong), nothing is created.
  if (i.aceSlot) {
    const slot = await assignSlot({ batchId: i.aceSlot.batchId, packageId: i.packageId!, clientId: client.id, startOn: i.aceSlot.startOn, customMonthlyCents: i.customMonthlyCents ?? undefined });
    if (!slot.ok) {
      await db.onboarding.delete({ where: { id: onboarding.id } });
      await db.client.delete({ where: { id: client.id } });
      return { ok: false, error: slot.error };
    }
  }
  await writeAudit({ actorId: actor.id, action: "onboarding_started", entity: "Client", entityId: client.id, after: { type: i.type, packageId: i.packageId ?? null, companyName } });

  const url = onboardingLink(onboarding.id);
  const t = templates.onboardingInvite({ name, url, ace: i.type === "ACE" });
  await sendNotice({ key: `onboarding-invite:${onboarding.id}`, kind: "onboarding-invite", clientId: client.id, to: { name, email, phone: client.phone }, email: t, sms: t.sms });
  return { ok: true, onboardingId: onboarding.id, clientId: client.id, url };
}

/**
 * Owners: waive a new client's onboarding fee (Jose sometimes does). Allowed until a fee invoice exists or the fee
 * is paid. The client still saves a bank account or card for autopay; billing starts 14 days after that.
 * A copy the client already signed keeps the fee it showed; the waiver is in the audit log.
 */
export async function waiveOnboardingFee(onboardingId: string): Promise<ActionResult> {
  let actor;
  try {
    actor = await requirePermission("discounts.apply");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "Only Owners can waive the onboarding fee." };
    throw e;
  }
  const o = await db.onboarding.findUnique({ where: { id: onboardingId } });
  if (!o) return { ok: false, error: "Onboarding not found." };
  const done = await db.onboarding.updateMany({
    where: { id: onboardingId, feePaidAt: null, feeSubmittedAt: null, feeInvoiceId: null, completedAt: null },
    data: { onboardingFeeCents: 0 },
  });
  if (done.count !== 1) return { ok: false, error: "The fee can't be waived now: the client has already paid it or a payment is under way." };
  await writeAudit({ actorId: actor.id, action: "onboarding_fee_waived", entity: "Onboarding", entityId: onboardingId, after: { previousCents: o.onboardingFeeCents } });
  return { ok: true };
}

/**
 * Staff: send a client their onboarding link again (to the email and phone on file, so fix those first if they were
 * wrong). Each resend is its own notice, so it goes out even when the first invite was skipped or never arrived.
 */
export async function resendOnboardingLink(onboardingId: string): Promise<ActionResult<{ sentTo: string }>> {
  const actor = await requirePermission("onboarding.manage");
  const o = await db.onboarding.findUnique({ where: { id: onboardingId }, include: { client: true } });
  if (!o) return { ok: false, error: "Onboarding not found." };
  if (o.completedAt) return { ok: false, error: "This client has already finished onboarding." };
  const c = o.client;
  if (!c.email && !c.phone) return { ok: false, error: "This client has no email or phone on file. Add one first." };
  // A client who is already on the intake form gets the intake wording; anyone earlier gets the welcome email again.
  const atIntake = nextStep(o, c.type) === "intake";
  const t = atIntake ? templates.onboardingIntake({ name: c.name, url: onboardingLink(o.id) }) : templates.onboardingInvite({ name: c.name, url: onboardingLink(o.id), ace: c.type === "ACE" });
  const kind = atIntake ? "onboarding-intake" : "onboarding-invite";
  const key = `${kind}:${o.id}:resend:${randomUUID()}`;
  const r = await sendNotice({ key, kind, clientId: c.id, to: { name: c.name, email: c.email, phone: c.phone, ghlContactId: c.ghlContactId }, email: t, sms: t.sms });
  const row = await db.notification.findUnique({ where: { key } });
  await writeAudit({ actorId: actor.id, action: "onboarding_link_resent", entity: "Onboarding", entityId: o.id, after: { result: r, to: row?.to ?? null } });
  if (r !== "SENT") {
    const why = row?.error ? ` (${row.error})` : "";
    return { ok: false, error: r === "SKIPPED" ? `Not sent${why}.` : `Sending failed${why}. Try again in a minute.` };
  }
  return { ok: true, sentTo: row?.to ?? "" };
}
