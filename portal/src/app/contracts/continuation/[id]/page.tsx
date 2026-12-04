import { notFound } from "next/navigation";
import { requirePermission } from "@/auth/permissions";
import { continuationView } from "@/ace/agreement";
import { formatUsd } from "@/lib/money";
import { fmtDate } from "@/lib/format";
import { PortalHeader } from "@/app/PortalHeader";
import { ContinuationCountersign } from "./CountersignButton";

export const dynamic = "force-dynamic";

/** Owners / Super Admin: review and countersign an ACE client's continuation agreement. */
export default async function ContinuationContractPage({ params }: { params: Promise<{ id: string }> }) {
  const viewer = await requirePermission("ace.manage");
  const { id } = await params;
  const c = await continuationView(id);
  if (!c) notFound();
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/contracts">← Signed agreements</a></p>
        <h2>{c.clientName} · {c.packageName} (continuation after ACE)</h2>
        <section className="panel pad">
          <p>
            {formatUsd(c.monthlyCents)}/month from {fmtDate(c.startsOn)}. Signed by <strong>{c.signerName}</strong> on {fmtDate(c.signedAt)} from IP {c.signerIp}. Contract version {c.contractVersion}.
            <br /><span className="muted">Fingerprint (SHA-256) of the signed text: <code>{c.signedHash}</code></span>
          </p>
          {c.voidedAt ? (
            <p className="form-error">Voided on {fmtDate(c.voidedAt)}: {c.voidedReason}. The client signs a new agreement for the new package.</p>
          ) : c.countersignedAt ? (
            <p className="form-ok">Countersigned by {c.countersignedBy} on {fmtDate(c.countersignedAt)}. The fully signed copy was emailed to the client, the countersigner and the office copy address. <a href={`/contracts/continuation/${c.id}/pdf`}>Download PDF</a></p>
          ) : (
            <ContinuationCountersign agreementId={c.id} signerName={viewer.name} today={new Date().toLocaleDateString("en-US", { timeZone: process.env.BUSINESS_TZ ?? "America/New_York", dateStyle: "long" })} />
          )}
        </section>
        <section className="panel pad">
          <pre className="contract">{c.text}</pre>
        </section>
      </main>
    </>
  );
}
