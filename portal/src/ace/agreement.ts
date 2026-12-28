import { db } from "@/lib/db";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { verifyLink, signLink, linkExpired, EXPIRED_LINK_MESSAGE } from "@/lib/links";
import { aceContinuationTemplate, renderContract, sha256 } from "@/domain/contract";
import { parseSignatureImage, signatureBytes } from "@/domain/signature";
import { contractFor } from "@/packages/contracts";
import { getCountersigner, getOnboardingSettings } from "@/settings/onboarding";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { baseUrl } from "@/notify/payments";
import { renderAgreementPdf } from "@/onboarding/agreementPdf";
import { executedText } from "@/onboarding/countersign";
import { formatUsd } from "@/lib/money";
import type { ActionResult } from "@/billing/discounts";

const TZ = process.env.BUSINESS_TZ ?? "America/New_York";
const fmtDay = (d: Date) => d.toLocaleDateString("en-US", { timeZone: TZ, year: "numeric", month: "long", day: "numeric" });
const fmtWhen = (d: Date) => `${d.toLocaleString("en-US", { timeZone: TZ, dateStyle: "long", timeStyle: "short" })} (${TZ})`;
const DASH = "—";

/** What the client is being offered for after their prepaid months: package, monthly price and the first billing day. */
export type ContinuationOffer = {
  clientId: string;
  clientName: string;
  packageId: string;
  packageName: string;
  monthlyCents: number;
  /** True when an Owner picked a different package than the one the client was prepaid on. */
  changed: boolean;
  startsOn: Date;
  template: string;
  version: string;
  values: Record<string, string>;
};

/**
 * Pure-ish: the offer for an ACE client who is continuing. The package is the one an Owner chose for them
 * (an upgrade or downgrade), or else the one they were prepaid on. Null when something needed is missing.
 */
export async function continuationOffer(clientId: string, now: Date = new Date()): Promise<ContinuationOffer | { error: string }> {
  const c = await db.client.findUnique({ where: { id: clientId } });
  if (!c || c.type !== "ACE" || !c.aceSlotId || !c.acePrepaidUntil) return { error: "This isn't an ACE client." };
  const pkgId = c.continuationPackageId ?? c.packageId;
  const pkg = pkgId ? await db.package.findUnique({ where: { id: pkgId } }) : null;
  if (!pkg) return { error: "This client has no package." };
  const slot = await db.aceSlot.findUnique({ where: { id: c.aceSlotId } });
  const monthlyCents = pkg.isCustom ? c.continuationMonthlyCents ?? (pkg.id === c.packageId ? slot?.customMonthlyCents ?? 0 : 0) : pkg.monthlyPriceCents;
  if (!monthlyCents || monthlyCents <= 0) return { error: "This package needs a monthly price." };
  const found = await contractFor(pkg);
  if (!found) return { error: "This package has no agreement text yet." };

  // Billing starts the day after the prepaid period; if that has passed, today.
  const first = new Date(c.acePrepaidUntil.getTime() + 1000);
  const startsOn = first > now ? first : now;
  const onboarding = await db.onboarding.findUnique({ where: { clientId } });
  const d = (onboarding?.details ?? {}) as Record<string, string | undefined>;
  const val = (k: string) => (d[k]?.trim() ? d[k]!.trim() : DASH);
  const values = {
    date: fmtDay(now),
    client_name: d.business?.trim() || c.companyName || c.name,
    client_first_name: d.firstName?.trim() || c.name.split(" ")[0] || "",
    phone: val("phone") === DASH && c.phone ? c.phone : val("phone"),
    address1: val("address1"),
    address2: d.address2?.trim() ?? "",
    city: val("city"),
    state: val("state"),
    zip: val("zip"),
    signer_name: d.signerName?.trim() || c.name,
    onboarding_fee: "$0.00",
    monthly_amount: formatUsd(monthlyCents),
  };
  return {
    clientId,
    clientName: c.name,
    packageId: pkg.id,
    packageName: pkg.name,
    monthlyCents,
    changed: pkg.id !== c.packageId,
    startsOn,
    template: aceContinuationTemplate(found.template, { startsOn: fmtDay(startsOn), packageName: pkg.name }),
    version: found.version,
    values,
  };
}

export function renderOffer(o: ContinuationOffer, marks: Parameters<typeof renderContract>[2] = {}) {
  return renderContract(o.template, o.values, marks);
}

/** The agreement the client signed for what is offered now (not voided, same package and price). */
export async function activeAgreement(clientId: string, offer?: ContinuationOffer) {
  const rows = await db.continuationAgreement.findMany({ where: { clientId, voidedAt: null }, orderBy: { signedAt: "desc" } });
  const a = rows[0] ?? null;
  if (!a) return null;
  if (offer && (a.packageId !== offer.packageId || a.monthlyCents !== offer.monthlyCents)) return null;
  return a;
}

export type SignContinuationInput = { agree: boolean; signerName: string; signatureImage?: string | null };

/** Public (client's link): the client signs the continuation agreement. Needs an Owner's or the client's "Yes" first. */
export async function signContinuation(token: string, i: SignContinuationInput, ip: string, now: Date = new Date()): Promise<ActionResult> {
  const clientId = verifyLink("ace-continue", token);
  if (!clientId && linkExpired("ace-continue", token)) return { ok: false, error: EXPIRED_LINK_MESSAGE };
  const client = clientId ? await db.client.findUnique({ where: { id: clientId } }) : null;
  if (!client || client.type !== "ACE") return { ok: false, error: "This link isn't valid. Please use the link Book Clarity sent you." };
  if (client.continuationDecision !== "CONTINUING" || client.endedAt || client.stripeSubscriptionId) return { ok: false, error: "This link is no longer active. If you'd like to continue with Book Clarity, please contact us." };
  const offer = await continuationOffer(client.id, now);
  if ("error" in offer) return { ok: false, error: offer.error };
  if (!client.continuationPackageConfirmedAt) return { ok: false, error: "We're still confirming your package. We'll email you as soon as your agreement is ready to sign." };
  if (await activeAgreement(client.id, offer)) return { ok: false, error: "You have already signed this agreement." };
  if (!i.agree) return { ok: false, error: "Please tick the box to agree." };

  let signatureImage: string | null = null;
  if (i.signatureImage !== undefined && i.signatureImage !== null) {
    const sig = parseSignatureImage(i.signatureImage);
    if (!sig.ok) return { ok: false, error: sig.error };
    signatureImage = sig.image;
  } else {
    const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
    if (norm(i.signerName) !== norm(offer.values.signer_name)) return { ok: false, error: `Please type your full name exactly as entered: ${offer.values.signer_name}` };
  }
  const { text } = renderOffer(offer, {
    checks: { confirm_details: true, agree_autopay: true },
    signatures: { client: offer.values.signer_name },
    signedAt: { client: fmtWhen(now) },
  });
  const row = await db.continuationAgreement.create({
    data: {
      clientId: client.id,
      packageId: offer.packageId,
      monthlyCents: offer.monthlyCents,
      startsOn: offer.startsOn,
      contractVersion: offer.version,
      signedAt: now,
      signerName: offer.values.signer_name,
      signerIp: ip,
      signedText: text,
      signedHash: sha256(text),
      signatureImage,
    },
  });
  await writeAudit({ actorId: null, action: "continuation_agreement_signed", entity: "Client", entityId: client.id, after: { agreementId: row.id, packageId: offer.packageId, monthlyCents: offer.monthlyCents, hash: row.signedHash, ip } });
  const signer = await getCountersigner();
  if (signer) {
    const t = templates.countersignRequest({ name: signer.name, clientName: offer.values.client_name, packageName: `${offer.packageName} continuation`, url: `${baseUrl()}/contracts/continuation/${row.id}` });
    await sendNotice({ key: `countersign-request:continuation:${row.id}`, kind: "countersign-request", to: { name: signer.name, email: signer.email }, email: t });
  }
  return { ok: true };
}

/**
 * Owners / Super Admin: set the package (and, for Custom, the monthly price) an ACE client will have after their
 * prepaid months: an upgrade or a downgrade. A signed agreement for the old package is voided, so the client signs again.
 */
export async function changeContinuationPackageNow(
  clientId: string,
  packageId: string,
  customMonthlyCents: number | null,
  actorId: string | null,
): Promise<ActionResult<{ direction: "upgrade" | "downgrade" | "same"; voided: boolean }>> {
  const client = await db.client.findUnique({ where: { id: clientId } });
  if (!client || client.type !== "ACE" || !client.aceSlotId) return { ok: false, error: "This isn't an ACE client." };
  if (client.stripeSubscriptionId) return { ok: false, error: "This client is already on autopay. Change their package on their client page instead." };
  if (client.endedAt && client.endedAt <= new Date()) return { ok: false, error: "This client's service has already ended." };
  const pkg = await db.package.findUnique({ where: { id: packageId } });
  if (!pkg || !pkg.active) return { ok: false, error: "Choose an active package." };
  if (pkg.isCustom) {
    if (!customMonthlyCents || !Number.isInteger(customMonthlyCents) || customMonthlyCents <= 0) return { ok: false, error: "Enter the monthly price for this Custom package." };
  } else if (!pkg.stripePriceId) {
    return { ok: false, error: "Link this package to a Stripe price in Settings → Packages first." };
  }

  const before = await continuationOffer(clientId);
  const beforeCents = "error" in before ? 0 : before.monthlyCents;
  const afterCents = pkg.isCustom ? customMonthlyCents! : pkg.monthlyPriceCents;
  const sameAsPrepaid = pkg.id === client.packageId && !pkg.isCustom;
  const unchanged = (client.continuationPackageId ?? client.packageId) === pkg.id && beforeCents === afterCents;
  if (unchanged) return { ok: true, direction: "same", voided: false };

  await db.client.update({
    where: { id: clientId },
    data: { continuationPackageId: sameAsPrepaid ? null : pkg.id, continuationMonthlyCents: pkg.isCustom ? customMonthlyCents : null },
  });
  const voided = await db.continuationAgreement.updateMany({
    where: { clientId, voidedAt: null },
    data: { voidedAt: new Date(), voidedReason: "Package or price changed before payment setup" },
  });
  const direction = afterCents > beforeCents ? "upgrade" : afterCents < beforeCents ? "downgrade" : "same";
  await writeAudit({
    actorId,
    action: "ace_continuation_package_changed",
    entity: "Client",
    entityId: clientId,
    before: { packageId: client.continuationPackageId ?? client.packageId, monthlyCents: beforeCents },
    after: { packageId: pkg.id, monthlyCents: afterCents, direction, voidedSignedAgreements: voided.count },
  });
  return { ok: true, direction, voided: voided.count > 0 };
}

export async function changeContinuationPackage(clientId: string, packageId: string, customMonthlyCents: number | null) {
  try {
    const actor = await requirePermission("ace.manage");
    return await changeContinuationPackageNow(clientId, packageId, customMonthlyCents, actor.id);
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false as const, error: "Only the Super Admin and Owners can change an ACE client's package." };
    throw e;
  }
}

/**
 * Owners / Super Admin: the first step of the continuation. Sets (or keeps) the package and price the client
 * continues on and confirms it, which is what lets the client sign. If the client has already said Yes they are
 * emailed their agreement link right away. Choosing before the client signs means they sign only once.
 */
export async function confirmContinuationPackage(clientId: string, packageId: string, customMonthlyCents: number | null, now: Date = new Date()) {
  let actor;
  try {
    actor = await requirePermission("ace.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false as const, error: "Only the Super Admin and Owners can confirm an ACE client's package." };
    throw e;
  }
  const changed = await changeContinuationPackageNow(clientId, packageId, customMonthlyCents, actor.id);
  if (!changed.ok) return changed;
  const offer = await continuationOffer(clientId, now);
  if ("error" in offer) return { ok: false as const, error: offer.error };
  await db.client.update({ where: { id: clientId }, data: { continuationPackageConfirmedAt: now, continuationPackageConfirmedById: actor.id } });
  await writeAudit({ actorId: actor.id, action: "ace_continuation_package_confirmed", entity: "Client", entityId: clientId, after: { packageId: offer.packageId, monthlyCents: offer.monthlyCents } });
  const client = await db.client.findUniqueOrThrow({ where: { id: clientId } });
  let emailed = false;
  if (client.continuationDecision === "CONTINUING" && !client.endedAt) {
    const t = templates.aceAgreementReady({
      name: client.name,
      packageName: offer.packageName,
      monthly: formatUsd(offer.monthlyCents),
      endDate: fmtDay(client.acePrepaidUntil!),
      agreementUrl: `${baseUrl()}/continue/${signLink("ace-continue", clientId)}/agreement`,
    });
    await sendNotice({
      key: `ace-agreement-ready:${clientId}:${now.getTime()}`,
      kind: "ace_agreement_ready",
      clientId,
      to: { name: client.name, email: client.email, phone: client.phone, ghlContactId: client.ghlContactId },
      email: { subject: t.subject, html: t.html },
      sms: t.sms,
    });
    emailed = true;
  }
  return { ok: true as const, direction: changed.direction, voided: changed.voided, emailed };
}

/** Where each continuing client stands, for the ACE page. */
export async function continuationStatuses(clientIds: string[]) {
  const out = new Map<string, { packageName: string; monthlyCents: number; changed: boolean; confirmed: boolean; agreement: "none" | "signed" | "countersigned"; agreementId: string | null }>();
  for (const id of clientIds) {
    const offer = await continuationOffer(id);
    if ("error" in offer) continue;
    const a = await activeAgreement(id, offer);
    const c = await db.client.findUnique({ where: { id }, select: { continuationPackageConfirmedAt: true } });
    out.set(id, { confirmed: !!c?.continuationPackageConfirmedAt, packageName: offer.packageName, monthlyCents: offer.monthlyCents, changed: offer.changed, agreement: a ? (a.countersignedAt ? "countersigned" : "signed") : "none", agreementId: a?.id ?? null });
  }
  return out;
}

/* ------------------------------ countersigning ------------------------------ */

const PURPOSE = "continuation-copy";
export const continuationCopyLink = (id: string, base: string) => `${base}/contracts/continuation/copy/${signLink(PURPOSE, id)}`;
export const continuationIdFromCopyToken = (token: string) => verifyLink(PURPOSE, token);

export async function continuationView(id: string) {
  await requirePermission("ace.manage");
  const a = await db.continuationAgreement.findUnique({ where: { id } });
  if (!a) return null;
  const [client, pkg, by] = await Promise.all([
    db.client.findUnique({ where: { id: a.clientId } }),
    db.package.findUnique({ where: { id: a.packageId } }),
    a.countersignedById ? db.user.findUnique({ where: { id: a.countersignedById } }) : null,
  ]);
  return {
    ...a,
    clientName: client?.name ?? "",
    packageName: pkg?.name ?? "",
    countersignedBy: by?.name ?? null,
    text: a.countersignedAt && by ? executedText(a.signedText, by.name, fmtWhen(a.countersignedAt)) : a.signedText,
  };
}

/** Owners / Super Admin: countersign a continuation agreement, then email everyone the fully signed copy. */
export async function countersignContinuation(id: string, now: Date = new Date(), drawn?: string | null): Promise<ActionResult> {
  let actor;
  try {
    actor = await requirePermission("ace.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "Only Owners can countersign agreements." };
    throw e;
  }
  let countersignatureImage: string | null = null;
  if (drawn !== undefined && drawn !== null) {
    const sig = parseSignatureImage(drawn);
    if (!sig.ok) return { ok: false, error: sig.error };
    countersignatureImage = sig.image;
  }
  const done = await db.continuationAgreement.updateMany({ where: { id, countersignedAt: null, voidedAt: null }, data: { countersignedAt: now, countersignedById: actor.id, countersignatureImage } });
  if (done.count !== 1) return { ok: false, error: "This agreement isn't waiting for a countersignature." };
  const a = await db.continuationAgreement.findUniqueOrThrow({ where: { id } });
  const client = await db.client.findUniqueOrThrow({ where: { id: a.clientId } });
  await writeAudit({ actorId: actor.id, action: "continuation_agreement_countersigned", entity: "Client", entityId: client.id, after: { agreementId: id, signedHash: a.signedHash, signature: countersignatureImage ? { drawn: true, hash: sha256(countersignatureImage) } : { typed: true } } });
  const text = executedText(a.signedText, actor.name, fmtWhen(now));
  const downloadUrl = continuationCopyLink(id, baseUrl());
  const t = templates.contractExecuted({ name: client.name, text, downloadUrl });
  await sendNotice({ key: `contract-executed:continuation:${id}`, kind: "contract-executed", clientId: client.id, to: { name: client.name, email: client.email }, email: t });
  const staff = templates.contractExecutedCopy({ clientName: client.name, text, downloadUrl });
  await sendNotice({ key: `contract-executed-staff:continuation:${id}:${actor.id}`, kind: "contract-executed-staff", to: { name: actor.name, email: actor.email }, email: staff });
  const copyTo = (await getOnboardingSettings()).contractCopyEmail;
  if (copyTo && copyTo.toLowerCase() !== actor.email.toLowerCase()) {
    await sendNotice({ key: `contract-executed-copy:continuation:${id}`, kind: "contract-executed-copy", to: { name: "Book Clarity", email: copyTo }, email: staff });
  }
  return { ok: true };
}

/** The fully signed continuation agreement as a PDF; null until countersigned. */
export async function executedContinuationPdf(id: string): Promise<{ bytes: Uint8Array; filename: string } | null> {
  const a = await db.continuationAgreement.findUnique({ where: { id } });
  if (!a?.countersignedAt || a.voidedAt) return null;
  const [client, pkg, by] = await Promise.all([
    db.client.findUniqueOrThrow({ where: { id: a.clientId } }),
    db.package.findUnique({ where: { id: a.packageId } }),
    a.countersignedById ? db.user.findUnique({ where: { id: a.countersignedById } }) : null,
  ]);
  const countersigner = by?.name ?? "Book Clarity, LLC";
  const body = executedText(a.signedText, countersigner, fmtWhen(a.countersignedAt));
  const bytes = await renderAgreementPdf({
    clientName: client.name,
    packageName: pkg?.name ?? null,
    bodyLines: body.split("\n"),
    signerName: a.signerName,
    countersigner,
    signedAt: fmtWhen(a.signedAt),
    countersignedAt: fmtWhen(a.countersignedAt),
    signerIp: a.signerIp,
    clientMethod: a.signatureImage ? "drawn signature" : "typed name",
    providerMethod: a.countersignatureImage ? "drawn signature" : "typed name",
    contractVersion: a.contractVersion,
    fingerprint: a.signedHash,
    clientSignature: a.signatureImage ? signatureBytes(a.signatureImage) : null,
    providerSignature: a.countersignatureImage ? signatureBytes(a.countersignatureImage) : null,
  });
  const safe = client.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "client";
  return { bytes, filename: `Book-Clarity-continuation-agreement-${safe}-${a.countersignedAt.toISOString().slice(0, 10)}.pdf` };
}

/** Owners: every continuation agreement, newest first (for the Signed agreements page). */
export async function signedContinuations() {
  await requirePermission("ace.manage");
  const rows = await db.continuationAgreement.findMany({ orderBy: { signedAt: "desc" } });
  const [clients, packages] = await Promise.all([
    db.client.findMany({ where: { id: { in: rows.map((r) => r.clientId) } }, select: { id: true, name: true } }),
    db.package.findMany({ select: { id: true, name: true } }),
  ]);
  const cname = new Map(clients.map((c) => [c.id, c.name]));
  const pname = new Map(packages.map((p) => [p.id, p.name]));
  return rows.map((r) => ({ id: r.id, clientId: r.clientId, clientName: cname.get(r.clientId) ?? "", packageName: pname.get(r.packageId) ?? "", monthlyCents: r.monthlyCents, signerName: r.signerName, signedAt: r.signedAt, countersignedAt: r.countersignedAt, voidedAt: r.voidedAt }));
}
