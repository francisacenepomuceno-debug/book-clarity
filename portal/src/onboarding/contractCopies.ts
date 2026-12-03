import { signatureBytes } from "@/domain/signature";
import { db } from "@/lib/db";
import { requirePermission } from "@/auth/permissions";
import { signLink, verifyLink } from "@/lib/links";
import { renderAgreementPdf } from "@/onboarding/agreementPdf";
import { executedText } from "@/onboarding/countersign";

const TZ = process.env.BUSINESS_TZ ?? "America/New_York";
const PURPOSE = "contract-copy";
const when = (d: Date) => `${d.toLocaleString("en-US", { timeZone: TZ, dateStyle: "long", timeStyle: "short" })} (${TZ})`;

/** Non-expiring download link for the fully signed copy (sent to the client and staff). */
export const contractCopyLink = (onboardingId: string, base: string) => `${base}/contracts/copy/${signLink(PURPOSE, onboardingId)}`;
export const onboardingIdFromCopyToken = (token: string) => verifyLink(PURPOSE, token);

/**
 * The fully signed agreement as a PDF, rebuilt from what the portal stored when each party signed
 * (the exact text the client signed, its SHA-256 fingerprint, times, IP address and the countersigner).
 * Null until Book Clarity has countersigned.
 */
export async function executedContractPdf(onboardingId: string): Promise<{ bytes: Uint8Array; filename: string; lines: string[] } | null> {
  const o = await db.onboarding.findUnique({ where: { id: onboardingId }, include: { client: { include: { package: true } } } });
  if (!o?.signedText || !o.countersignedAt || !o.signedAt) return null;
  const by = o.countersignedById ? await db.user.findUnique({ where: { id: o.countersignedById } }) : null;
  const countersigner = by?.name ?? "Book Clarity, LLC";
  const body = executedText(o.signedText, countersigner, when(o.countersignedAt));
  const record = [
    "",
    "Signing record",
    `Client: signed electronically by ${o.signerName} (${o.signatureImage ? "drawn signature" : "typed name"}) on ${when(o.signedAt)}, from IP ${o.signerIp ?? "unknown"}.`,
    `Book Clarity, LLC: countersigned electronically by ${countersigner} (${o.countersignatureImage ? "drawn signature" : "typed name"}) on ${when(o.countersignedAt)}.`,
    `Contract version ${o.contractVersion ?? "—"}. SHA-256 fingerprint of the text the client signed: ${o.signedHash ?? "—"}`,
  ];
  const lines = [...body.split("\n"), ...record];

  const bytes = await renderAgreementPdf({
    clientName: o.client.name,
    packageName: o.client.package?.name ?? null,
    bodyLines: body.split("\n"),
    signerName: o.signerName ?? "",
    countersigner,
    signedAt: when(o.signedAt),
    countersignedAt: when(o.countersignedAt),
    signerIp: o.signerIp,
    clientMethod: o.signatureImage ? "drawn signature" : "typed name",
    providerMethod: o.countersignatureImage ? "drawn signature" : "typed name",
    contractVersion: o.contractVersion ?? "—",
    fingerprint: o.signedHash ?? "—",
    clientSignature: o.signatureImage ? signatureBytes(o.signatureImage) : null,
    providerSignature: o.countersignatureImage ? signatureBytes(o.countersignatureImage) : null,
  });
  const safe = o.client.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "client";
  return { bytes, filename: `Book-Clarity-agreement-${safe}-${o.countersignedAt.toISOString().slice(0, 10)}.pdf`, lines };
}

/** Owners: every agreement a client has signed, newest first. */
export async function signedContracts() {
  await requirePermission("ace.manage");
  const rows = await db.onboarding.findMany({
    where: { signedAt: { not: null } },
    include: { client: { include: { package: true } } },
    orderBy: { signedAt: "desc" },
  });
  return rows.map((o) => ({
    onboardingId: o.id,
    clientId: o.clientId,
    clientName: o.client.name,
    packageName: o.client.package?.name ?? null,
    signerName: o.signerName,
    signedAt: o.signedAt!,
    countersignedAt: o.countersignedAt,
    status: o.countersignedAt ? "Fully signed" : "Waiting for countersignature",
  }));
}
