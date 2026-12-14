import { notFound } from "next/navigation";
import { can, requirePermission } from "@/auth/permissions";
import { statementLines, listStatements } from "@/commissions/statements";
import { formatUsd } from "@/lib/money";
import { fmtDate, fmtMonth } from "@/lib/format";
import { PortalHeader } from "@/app/PortalHeader";
import { MoveLineForm, RemoveLineForm, UndoPaidForm } from "@/app/commissions/Forms";
import { monthOf } from "@/domain/commission";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function StatementPage({ params }: { params: Promise<{ executiveId: string; month: string }> }) {
  const viewer = await requirePermission("commissions.view");
  const { executiveId, month } = await params;
  const summary = (await listStatements()).find((s) => s.executiveId === executiveId && s.month === month);
  if (!summary) {
    // A statement with nothing on it (e.g. its only line was just moved to another month) isn't an error.
    const exec = /^\d{4}-\d{2}$/.test(month) ? await db.executive.findUnique({ where: { id: executiveId } }) : null;
    if (!exec) notFound();
    return (
      <>
        <PortalHeader role={viewer.role} viewerName={viewer.name} />
        <main>
          <p><a href="/commissions">← Commissions</a></p>
          <h2>{exec.name} · {fmtMonth(month)}</h2>
          <p className="muted">There is nothing on this statement. If you just moved its only line to another month, it is on that month&apos;s statement now.</p>
        </main>
      </>
    );
  }
  const lines = await statementLines(executiveId, month);
  const execRow = await db.executive.findUnique({ where: { id: executiveId }, select: { kind: true, w9Status: true } });
  const canEdit = can(viewer.role, "commissions.markPaid");
  const thisMonth = monthOf(new Date(), process.env.BUSINESS_TZ ?? "America/New_York");

  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/commissions">← Commissions</a></p>
        <h2>{summary.executiveName} · {fmtMonth(month)}</h2>
        {execRow?.kind === "AFFILIATE" && execRow.w9Status !== "RECEIVED" && (
          <p className="form-error">Affiliate: W-9 {execRow.w9Status === "REQUESTED" ? "requested but not received yet" : "not on file"}. Get it before paying, for the 1099.</p>
        )}
        <p className="muted">
          {summary.status === "PAID"
            ? `Paid ${fmtDate(summary.paidAt)}${summary.paidMethod ? ` by ${summary.paidMethod}` : ""}${summary.paidReference ? ` (transaction ${summary.paidReference})` : ""} · locked`
            : "Not paid yet"}{" "}
          · total {formatUsd(summary.totalCents)} · <a href={`/commissions/${executiveId}/${month}/pdf`}>Download PDF</a>
        </p>
        {canEdit && summary.status === "PAID" && <UndoPaidForm executiveId={executiveId} month={month} label={`${summary.executiveName}, ${fmtMonth(month)}`} />}
        <section className="panel">
          <table>
            <thead>
              <tr><th>Date</th><th>Client</th><th>Type</th><th>Paid month</th><th className="num">Base</th><th className="num">Rate</th><th className="num">Commission</th></tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td>{fmtDate(l.occurredAt)}</td>
                  <td>{l.clientName}{l.note && <div className="muted">{l.note}</div>}{canEdit && summary.status !== "PAID" && <MoveLineForm entryId={l.entryId} month={thisMonth} />}{l.kind === "MANUAL" && canEdit && summary.status !== "PAID" && <RemoveLineForm entryId={l.entryId} />}</td>
                  <td>{l.kind === "EARNED" ? "Payment" : l.kind === "ACE_PREPAID" ? "ACE months 1–6" : l.kind === "MANUAL" ? "Added by hand" : "Refund (clawback)"}</td>
                  <td>{l.kind === "ACE_PREPAID" ? "1–6" : l.windowIndex ? `${l.windowIndex} of ${l.windowMonths}` : "—"}</td>
                  <td className="num">{formatUsd(l.baseCents)}</td>
                  <td className="num">{l.rateBp / 100}%</td>
                  <td className="num">{formatUsd(l.amountCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </main>
    </>
  );
}
