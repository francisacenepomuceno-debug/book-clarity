import type { Client, Onboarding, Package } from "@prisma/client";
import { db } from "@/lib/db";
import { requirePermission } from "@/auth/permissions";
import { randomUUID } from "node:crypto";
import { nextStep, type OnboardingStep } from "@/domain/onboarding";
import { aceTemplate, renderContract, sha256, waivedFeeTemplate } from "@/domain/contract";
import { contractFor } from "@/packages/contracts";
import { onboardingIdFromToken, onboardingLinkExpired } from "@/onboarding/start";
import { EXPIRED_LINK_MESSAGE } from "@/lib/links";
import { sendIntakeEmailIfNext } from "@/onboarding/intakeEmail";
import { notifyOwnerIntakeSubmitted } from "@/onboarding/owner";
import { checkIntake, getCountersigner, getOnboardingSettings, parseIntakeQuestions } from "@/settings/onboarding";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { baseUrl } from "@/notify/payments";
import { formatUsd } from "@/lib/money";
import { writeAudit } from "@/audit/log";
import { parseSignatureImage } from "@/domain/signature";
import type { ActionResult } from "@/billing/discounts";

const TZ = process.env.BUSINESS_TZ ?? "America/New_York";
const BAD_LINK = "This link isn't valid. Please use the link Book Clarity sent you.";

export type Details = {
  business: string;
  firstName: string;
  signerName: string;
  phone: string;
  address1: string;
  address2: string;
  city: string;
  state: string;
  zip: string;
};
const REQUIRED: (keyof Details)[] = ["business", "firstName", "signerName", "phone", "address1", "city", "state", "zip"];

export type Loaded = { onboarding: Onboarding; client: Client; pkg: Package | null; step: OnboardingStep };

/** Public: the onboarding behind a link, and the client's current step. */
export async function loadOnboarding(token: string): Promise<Loaded | { error: string; step?: undefined }> {
  const id = onboardingIdFromToken(token);
  if (!id && onboardingLinkExpired(token)) return { error: EXPIRED_LINK_MESSAGE };
  const o = id ? await db.onboarding.findUnique({ where: { id }, include: { client: true } }) : null;
  if (!o) return { error: BAD_LINK };
  if (o.client.endedAt) return { error: "This onboarding link is no longer active. Please contact Book Clarity." };
  if (o.completedAt) return { error: "Your onboarding is already complete. Thank you!" };
  const pkg = o.packageId ? await db.package.findUnique({ where: { id: o.packageId } }) : null;
  const { client, ...onboarding } = o;
  return { onboarding, client, pkg, step: nextStep(onboarding, client.type) };
}

/** Loads the onboarding and checks the client is on `step`. */
async function at(token: string, step: OnboardingStep): Promise<Loaded | { error: string }> {
  const l = await loadOnboarding(token);
  if ("error" in l) return l;
  if (l.step !== step) return { error: "This step isn't available right now. Please reload the page." };
  return l;
}

/** Moves forward only if nobody else already completed this step (double clicks, two tabs). */
async function advance(id: string, guard: Record<string, null>, data: Record<string, unknown>, now: Date): Promise<boolean> {
  const r = await db.onboarding.updateMany({ where: { id, ...guard }, data: { ...data, lastProgressAt: now } });
  if (r.count === 1) await db.onboarding.updateMany({ where: { id, clientStartedAt: null }, data: { clientStartedAt: now } });
  return r.count === 1;
}

export async function choosePackage(token: string, packageId: string, now: Date = new Date()): Promise<ActionResult> {
  const l = await at(token, "package");
  if ("error" in l) return { ok: false, error: l.error };
  const pkg = await db.package.findUnique({ where: { id: packageId } });
  // Custom packages are priced per client: staff choose them when starting the onboarding.
  if (!pkg || !pkg.active || pkg.isCustom) return { ok: false, error: "Please choose one of the packages shown." };
  if (!pkg.stripePriceId) return { ok: false, error: "This package can't be chosen online right now. Please contact Book Clarity." };
  const ok = await advance(l.onboarding.id, { packageId: null }, { packageId: pkg.id, monthlyCents: pkg.monthlyPriceCents, onboardingFeeCents: l.onboarding.onboardingFeeCents ?? pkg.onboardingFeeCents }, now);
  if (ok) await db.client.update({ where: { id: l.client.id }, data: { packageId: pkg.id } });
  return ok ? { ok: true } : { ok: false, error: "This step isn't available right now. Please reload the page." };
}

export async function saveDetails(token: string, d: Details, now: Date = new Date()): Promise<ActionResult> {
  const l = await at(token, "details");
  if ("error" in l) return { ok: false, error: l.error };
  const clean = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, String(v ?? "").trim()])) as Details;
  const missing = REQUIRED.filter((k) => !clean[k]);
  if (missing.length) return { ok: false, error: "Please fill in every field (Address line 2 is optional)." };
  const ok = await advance(l.onboarding.id, {}, { details: clean }, now);
  // The business is the company; the person signing is the contact (as for clients who came from Stripe).
  if (ok) await db.client.update({ where: { id: l.client.id }, data: { companyName: clean.business, name: clean.signerName || l.client.name, phone: clean.phone, billingState: clean.state, ghlContactId: null } });
  return { ok: true };
}

const fmtDay = (d: Date) => d.toLocaleDateString("en-US", { timeZone: TZ, year: "numeric", month: "long", day: "numeric" });
const fmtWhen = (d: Date) => d.toLocaleString("en-US", { timeZone: TZ, dateStyle: "long", timeStyle: "short" });

/** The contract as the client sees it before signing (or null if the package has none). */
export async function contractPreview(l: Loaded, now: Date = new Date()) {
  if (!l.pkg) return null;
  const found = await contractFor(l.pkg);
  if (!found) return null;
  const waived = (l.onboarding.onboardingFeeCents ?? l.pkg.onboardingFeeCents) === 0;
  // The version stays the package contract's; only the fee and billing sentences differ:
  // ACE clients are prepaid for 6 months and charged nothing at signup; a waived fee bills the first month at signup.
  const c =
    l.client.type === "ACE"
      ? { ...found, template: aceTemplate(found.template) }
      : waived
        ? { ...found, template: waivedFeeTemplate(found.template) }
        : found;
  const d = (l.onboarding.details ?? {}) as Partial<Details>;
  const values = {
    date: fmtDay(now),
    client_name: d.business ?? l.client.name,
    client_first_name: d.firstName ?? "",
    phone: d.phone ?? "",
    address1: d.address1 ?? "",
    address2: d.address2 ?? "",
    city: d.city ?? "",
    state: d.state ?? "",
    zip: d.zip ?? "",
    signer_name: d.signerName ?? "",
    onboarding_fee: (l.onboarding.onboardingFeeCents ?? l.pkg.onboardingFeeCents) === 0 ? "$0.00 (waived)" : formatUsd(l.onboarding.onboardingFeeCents ?? l.pkg.onboardingFeeCents),
    monthly_amount: formatUsd(l.onboarding.monthlyCents ?? l.pkg.monthlyPriceCents),
  };
  const choices = [...c.template.matchAll(/\{\{choice:quickbooks\|([^}]*)\}\}/g)][0]?.[1].split("|") ?? [];
  return { ...c, values, quickbooksOptions: choices };
}

/** `signatureImage` set: the client drew their signature (and needn't type their name). Otherwise they typed it. */
export type SignInput = { signerName: string; confirmDetails: boolean; agreeAutopay: boolean; quickbooks: number | null; signatureImage?: string | null };

export async function signContract(token: string, s: SignInput, ip: string, now: Date = new Date()): Promise<ActionResult> {
  const l = await at(token, "contract");
  if ("error" in l) return { ok: false, error: l.error };
  const preview = await contractPreview(l, now);
  if (!preview) return { ok: false, error: "Your agreement isn't ready yet. Please contact Book Clarity." };
  if (!s.confirmDetails || !s.agreeAutopay) return { ok: false, error: "Please tick both boxes to agree." };
  if (preview.quickbooksOptions.length && (s.quickbooks == null || !preview.quickbooksOptions[s.quickbooks])) {
    return { ok: false, error: "Please choose a QuickBooks option." };
  }
  let signatureImage: string | null = null;
  if (s.signatureImage !== undefined && s.signatureImage !== null) {
    const sig = parseSignatureImage(s.signatureImage);
    if (!sig.ok) return { ok: false, error: sig.error };
    signatureImage = sig.image;
  } else {
    const expected = preview.values.signer_name.trim().toLowerCase().replace(/\s+/g, " ");
    if (s.signerName.trim().toLowerCase().replace(/\s+/g, " ") !== expected) {
      return { ok: false, error: `Please type your full name exactly as entered: ${preview.values.signer_name}` };
    }
  }
  const { text, missing } = renderContract(preview.template, preview.values, {
    checks: { confirm_details: true, agree_autopay: true },
    choices: s.quickbooks != null ? { quickbooks: s.quickbooks } : {},
    signatures: { client: preview.values.signer_name },
    signedAt: { client: `${fmtWhen(now)} (${TZ})` },
  });
  if (missing.length) return { ok: false, error: "Some of your details are missing. Please contact Book Clarity." };

  const ok = await advance(
    l.onboarding.id,
    { signedAt: null },
    {
      signedAt: now,
      signerName: preview.values.signer_name,
      signerIp: ip,
      signedText: text,
      signedHash: sha256(text),
      contractVersion: preview.version,
      quickbooks: s.quickbooks != null ? preview.quickbooksOptions[s.quickbooks] ?? null : null,
      signatureImage,
    },
    now,
  );
  if (!ok) return { ok: false, error: "This agreement was already signed." };
  await writeAudit({ actorId: null, action: "contract_signed", entity: "Onboarding", entityId: l.onboarding.id, after: { version: preview.version, hash: sha256(text), ip, signature: signatureImage ? { drawn: true, hash: sha256(signatureImage) } : { typed: true } } });

  const signer = await getCountersigner();
  if (signer) {
    const t = templates.countersignRequest({ name: signer.name, clientName: preview.values.client_name, packageName: l.pkg!.name, url: `${baseUrl()}/contracts/${l.onboarding.id}` });
    await sendNotice({ key: `countersign-request:${l.onboarding.id}`, kind: "countersign-request", to: { name: signer.name, email: signer.email }, email: t });
  }
  await sendIntakeEmailIfNext(l.onboarding.id);
  return { ok: true };
}

export async function intakeQuestions() {
  return parseIntakeQuestions((await getOnboardingSettings()).intakeQuestions);
}

/** Answers keyed q0, q1, …; stored with the question text so later edits to the questions don't lose meaning. */
export async function saveIntake(token: string, answers: Record<string, string>, now: Date = new Date()): Promise<ActionResult> {
  const l = await at(token, "intake");
  if ("error" in l) return { ok: false, error: l.error };
  const checked = checkIntake(await intakeQuestions(), answers);
  if (!checked.ok) return { ok: false, error: checked.error };
  const ok = await advance(l.onboarding.id, { intakeAt: null }, { intake: checked.answers, intakeAt: now }, now);
  if (!ok) return { ok: false, error: "This step isn't available right now. Please reload the page." };
  await emailIntakeToOffice(l.onboarding.id, checked.answers);
  await notifyOwnerIntakeSubmitted(l.onboarding.id);
  return { ok: true };
}

/** Tells the office inbox the intake is done, with every answer. Never blocks the client's submission. */
async function emailIntakeToOffice(onboardingId: string, answers: { question: string; answer: string }[], resend = false): Promise<boolean> {
  try {
    const to = (await getOnboardingSettings()).contractCopyEmail;
    if (!to) return false;
    const o = await db.onboarding.findUnique({ where: { id: onboardingId }, include: { client: true } });
    if (!o) return false;
    const t = templates.intakeSubmittedStaff({ clientName: o.client.name, answers, url: `${baseUrl()}/clients/${o.client.stripeSubscriptionId ?? o.clientId}` });
    const key = resend ? `intake-submitted-staff:${o.id}:resend:${randomUUID()}` : `intake-submitted-staff:${o.id}`;
    return (await sendNotice({ key, kind: "intake-submitted-staff", clientId: o.clientId, to: { name: "Book Clarity", email: to }, email: t })) === "SENT";
  } catch (e) {
    console.warn("[onboarding] intake office email failed", e);
    return false;
  }
}

/** Staff: email the office inbox the answers a client already submitted (each send is its own notice). */
export async function resendIntakeToOffice(onboardingId: string): Promise<ActionResult<{ sentTo: string }>> {
  await requirePermission("onboarding.manage");
  const o = await db.onboarding.findUnique({ where: { id: onboardingId } });
  const answers = (o?.intake ?? []) as { question: string; answer: string }[];
  if (!o?.intakeAt || !answers.length) return { ok: false, error: "This client hasn't submitted the intake form yet." };
  const to = (await getOnboardingSettings()).contractCopyEmail;
  if (!to) return { ok: false, error: "No office email is set in Settings → Onboarding." };
  const sent = await emailIntakeToOffice(onboardingId, answers, true);
  return sent ? { ok: true, sentTo: to } : { ok: false, error: "The email wasn't sent. Check that Client notices is ON and GHL is connected (Launch page)." };
}

/**
 * The client books on the calendar link, then presses the button. When the GHL calendar is connected the booking
 * must actually be on the calendar: if it isn't there (or GHL can't be reached) the step does NOT finish, so a
 * client can't skip the call by pressing the button. Only when no calendar is connected at all (nothing to check
 * against) does the client's word count.
 */
export async function confirmCallBooked(token: string, now: Date = new Date()): Promise<ActionResult> {
  const l = await at(token, "call");
  if ("error" in l) return { ok: false, error: l.error };
  const { syncOnboardingCalls } = await import("@/onboarding/callSync");
  let synced: Awaited<ReturnType<typeof syncOnboardingCalls>> | null = null;
  let checkFailed = false;
  try {
    synced = await syncOnboardingCalls({ onboardingIds: [l.onboarding.id], now });
  } catch (e) {
    console.warn("[onboarding] GHL calendar check failed", e);
    checkFailed = true;
  }
  if (synced?.recorded || synced?.completed) return { ok: true };
  const calendarConnected = checkFailed || (synced !== null && !synced.skipped);
  if (calendarConnected) {
    return {
      ok: false,
      error: checkFailed
        ? "We couldn't check our calendar just now. Please try again in a minute."
        : "We don't see your onboarding call on our calendar yet. Please pick a time with the Book your onboarding call button, then press this again.",
    };
  }
  const ok = await advance(l.onboarding.id, { callBookedAt: null }, { callBookedAt: now }, now);
  if (ok) {
    const { sendQuickbooksInvite } = await import("@/onboarding/quickbooks");
    await sendQuickbooksInvite(l.onboarding.id).catch((e) => console.warn("[onboarding] QuickBooks invite not sent", e));
  }
  return ok ? { ok: true } : { ok: false, error: "This step isn't available right now. Please reload the page." };
}
