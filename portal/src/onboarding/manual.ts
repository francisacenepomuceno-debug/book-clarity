import { db } from "@/lib/db";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { nextStep, STEP_LABEL, type OnboardingStep } from "@/domain/onboarding";
import { refreshClientStatus } from "@/stripe/clientStatusSync";
import type { ActionResult } from "@/billing/discounts";

async function owner() {
  try {
    return { actor: await requirePermission("discounts.apply") };
  } catch (e) {
    if (e instanceof ForbiddenError) return { error: "Only the Super Admin and Owners can change the onboarding pipeline by hand." };
    throw e;
  }
}

/**
 * Staff (Owners, Super Admin): puts a client who was signed up outside the portal (a manual DocuSign and Stripe
 * invoice) at the start of the onboarding pipeline as "Not started". Nothing is sent to the client. Their Stripe
 * invoices stop looking like a failed payment while they're in the pipeline.
 */
export async function addToPipeline(clientId: string): Promise<ActionResult<{ onboardingId: string }>> {
  const a = await owner();
  if ("error" in a) return { ok: false, error: a.error! };
  const c = await db.client.findUnique({ where: { id: clientId }, include: { onboarding: true, package: true } });
  if (!c) return { ok: false, error: "Client not found." };
  if (c.endedAt) return { ok: false, error: "This client has ended." };
  if (c.onboarding) return { ok: false, error: "This client is already in the onboarding pipeline." };
  const o = await db.onboarding.create({
    data: {
      clientId: c.id,
      addedManually: true,
      packageId: c.packageId,
      monthlyCents: c.package && !c.package.isCustom ? c.package.monthlyPriceCents : null,
      onboardingFeeCents: c.package?.onboardingFeeCents ?? null,
      createdById: a.actor.id,
    },
  });
  await writeAudit({ actorId: a.actor.id, action: "onboarding_added_manually", entity: "Client", entityId: c.id, after: { onboardingId: o.id } });
  await refreshClientStatus(c.id);
  return { ok: true, onboardingId: o.id };
}

const firstWord = (s: string) => s.trim().split(/\s+/)[0] ?? "";

/**
 * Staff (Owners, Super Admin): marks the client's current onboarding step as done by hand (signed in DocuSign,
 * fee paid in Stripe, and so on). Only the step they're on, so the pipeline moves one honest step at a time.
 */
export async function completeStepManually(onboardingId: string, now: Date = new Date()): Promise<ActionResult<{ step: OnboardingStep; next: OnboardingStep }>> {
  const a = await owner();
  if ("error" in a) return { ok: false, error: a.error! };
  const o = await db.onboarding.findUnique({ where: { id: onboardingId }, include: { client: { include: { package: true } } } });
  if (!o) return { ok: false, error: "Onboarding not found." };
  if (o.client.endedAt) return { ok: false, error: "This client has ended." };
  const step = nextStep(o, o.client.type);
  if (step === "done") return { ok: false, error: "This onboarding is already complete." };
  const c = o.client;
  const data: Record<string, unknown> = {};
  if (step === "package") {
    if (!c.package) return { ok: false, error: "Link this client to a package first (Package section on the client page)." };
    Object.assign(data, { packageId: c.package.id, monthlyCents: o.monthlyCents ?? (c.package.isCustom ? null : c.package.monthlyPriceCents), onboardingFeeCents: o.onboardingFeeCents ?? c.package.onboardingFeeCents });
    await db.client.update({ where: { id: c.id }, data: { packageId: c.package.id } });
  } else if (step === "details") {
    data.details = { business: c.companyName || c.name, firstName: firstWord(c.name), signerName: c.name, phone: c.phone ?? "", address1: "", address2: "", city: "", state: "", zip: "", enteredByStaff: true };
  } else if (step === "contract") {
    // Signed and countersigned outside the portal (DocuSign): nothing waits on a countersignature here.
    Object.assign(data, { signedAt: now, signerName: c.name, signedText: "Signed outside the portal (DocuSign); recorded by staff.", contractVersion: "manual", countersignedAt: now, countersignedById: a.actor.id });
  } else if (step === "intake") {
    Object.assign(data, { intakeAt: now, intake: [] });
  } else if (step === "payment") {
    data.feePaidAt = now;
  } else if (step === "call") {
    data.callBookedAt = now;
  } else if (step === "held") {
    Object.assign(data, { callHeldAt: now, callHeldById: a.actor.id });
  } else if (step === "quickbooks") {
    Object.assign(data, { quickbooksDoneAt: now, quickbooksDoneKind: "ACCEPTED", quickbooksDoneById: a.actor.id });
  }
  const after = { ...o, ...data };
  const next = nextStep(after as never, c.type);
  if (next === "done") data.completedAt = now;
  await db.onboarding.update({ where: { id: o.id }, data: { ...data, lastProgressAt: now, clientStartedAt: o.clientStartedAt ?? now } });
  if (step === "call") {
    const { sendQuickbooksInvite } = await import("@/onboarding/quickbooks");
    await sendQuickbooksInvite(o.id).catch((e) => console.warn("[onboarding] QuickBooks invite not sent", e));
  }
  await writeAudit({ actorId: a.actor.id, action: "onboarding_step_marked_manually", entity: "Onboarding", entityId: o.id, after: { step, label: STEP_LABEL[step], next } });
  await refreshClientStatus(c.id, now);
  return { ok: true, step, next };
}

/** True while a client sits in a hand-managed pipeline: their Stripe invoices aren't chased as failed payments. */
export async function inManualPipeline(clientId: string): Promise<boolean> {
  const o = await db.onboarding.findUnique({ where: { clientId }, select: { addedManually: true, completedAt: true } });
  return !!o && o.addedManually && !o.completedAt;
}
