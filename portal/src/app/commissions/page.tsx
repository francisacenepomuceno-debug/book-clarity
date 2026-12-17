import { can, requirePermission } from "@/auth/permissions";
import { pendingPayments } from "@/commissions/pending";
import { listStatements } from "@/commissions/statements";
import { unassignedClients } from "@/commissions/splits";
import { monthOf } from "@/domain/commission";
import { db } from "@/lib/db";
import { formatUsd } from "@/lib/money";
import { fmtDate, fmtMonth, todayInTz } from "@/lib/format";
import { STATUS_LABEL } from "@/domain/clientStatus";
import { PortalHeader } from "@/app/PortalHeader";
import { AddExecutiveForm, AddLineForm, AffiliateForm, AssignAceForm, MarkPaidForm, MergeExecutiveForm, PayoutForm, UndoPaidForm } from "./Forms";
import { PAYOUT_METHODS } from "@/commissions/splits";
import { MonthlyBreakdown } from "./MonthlyBreakdown";

export const dynamic = "force-dynamic";

export default async function CommissionsPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const viewer = await requirePermission("commissions.view");
  const canPay = can(viewer.role, "commissions.markPaid");
  const [statements, unassigned, executives, allClients, pending] = await Promise.all([
    listStatements(),
    unassignedClients(),
    db.executive.findMany({ orderBy: { name: "asc" } }),
    canPay ? db.client.findMany({ select: { name: true, companyName: true }, orderBy: [{ companyName: "asc" }, { name: "asc" }] }) : Promise.resolve([]),
    pendingPayments(),
  ]);
  const thisMonth = monthOf(new Date(), process.env.BUSINESS_TZ ?? "America/New_York");
  const today = todayInTz();
  const asked = (await searchParams).month;
  const breakdownMonth = asked && /^\d{4}-\d{2}$/.test(asked) ? asked : thisMonth;
  const aceUnassigned = canPay && unassigned.length ? await db.client.count({ where: { id: { in: unassigned.map((c) => c.id) }, type: "ACE" } }) : 0;
  const unpaidTotal = statements.filter((s) => s.status === "OPEN").reduce((n, s) => n + s.totalCents, 0);

  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/">← All clients</a></p>
        <h2>Commissions</h2>
        <p><a href="/settings/import">Import the commission spreadsheet</a></p>

        <section className="kpis">
          <div className="kpi"><div className="label">Unpaid commission</div><div className="value">{formatUsd(unpaidTotal)}</div><div className="sub">all open statements</div></div>
          <div className="kpi"><div className="label">Pending payments</div><div className="value">{pending.length}</div><div className="sub">{formatUsd(pending.reduce((n, p) => n + p.totalCents, 0))} still clearing</div></div>
          <div className="kpi"><div className="label">Clients without an owner</div><div className="value">{unassigned.length}</div></div>
        </section>

        <section className="panel pad" id="pending">
          <h3>Pending payments (Stripe is still processing)</h3>
          <p className="muted">Mostly bank (ACH) payments that haven&apos;t cleared yet. Commission is earned only once the payment clears.</p>
          {pending.length === 0 ? (
            <p className="muted">Nothing pending right now.</p>
          ) : (
            <table>
              <thead><tr><th>Client</th><th>Method</th><th className="num">Amount</th><th>Pending since</th><th>Commission on hold</th></tr></thead>
              <tbody>
                {pending.map((p) => (
                  <tr key={p.invoiceId}>
                    <td><a href={p.href}>{p.clientName}</a>{p.kind !== "SUBSCRIPTION" && <span className="muted"> · {p.kind.toLowerCase()}</span>}</td>
                    <td>{p.method}</td>
                    <td className="num">{formatUsd(p.totalCents)}</td>
                    <td>{fmtDate(p.since)}</td>
                    <td>{p.holding.length ? p.holding.map((h) => `${h.name} ${formatUsd(h.amountCents)}`).join(", ") : <span className="muted">none</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="panel">
          <table>
            <thead>
              <tr><th>Month</th><th>Executive</th><th className="num">Lines</th><th className="num">Total</th><th>Status</th><th></th></tr>
            </thead>
            <tbody>
              {statements.map((s) => (
                <tr key={`${s.executiveId}-${s.month}`}>
                  <td><a href={`/commissions/${s.executiveId}/${s.month}`}>{fmtMonth(s.month)}</a></td>
                  <td>{s.executiveName}{executives.find((e) => e.id === s.executiveId)?.kind === "AFFILIATE" && <> <span className="badge">Affiliate</span></>}</td>
                  <td className="num">{s.lineCount}</td>
                  <td className="num">{formatUsd(s.totalCents)}</td>
                  <td>{s.status === "PAID" ? `Paid ${fmtDate(s.paidAt)}${s.paidMethod ? ` · ${s.paidMethod}` : ""}` : s.month === thisMonth ? "In progress" : "Unpaid"}</td>
                  <td>
                    <a href={`/commissions/${s.executiveId}/${s.month}/pdf`}>PDF</a>
                    {canPay && s.status === "PAID" && <UndoPaidForm executiveId={s.executiveId} month={s.month} label={`${s.executiveName}, ${fmtMonth(s.month)}`} />}
                    {canPay && s.status === "OPEN" && s.month < thisMonth && <MarkPaidForm executiveId={s.executiveId} month={s.month} today={today} method={executives.find((e) => e.id === s.executiveId)?.payoutMethod ?? ""} methods={PAYOUT_METHODS} />}
                  </td>
                </tr>
              ))}
              {statements.length === 0 && <tr><td colSpan={6} className="muted">No commission yet. Set a commission owner on a client to start.</td></tr>}
            </tbody>
          </table>
        </section>

        <MonthlyBreakdown month={breakdownMonth} thisMonth={thisMonth} />

        {canPay && executives.length > 0 && (
          <section className="panel pad">
            <h3>Add a commission line</h3>
            <p className="muted">For a payment the portal can&apos;t see, such as a client who paid outside Stripe. It goes on the statement for the month of the date you pick and doesn&apos;t count toward the client&apos;s 12 paid months.</p>
            <AddLineForm executives={executives.filter((e) => e.active).map((e) => ({ id: e.id, name: e.name }))} clients={allClients.map((c) => (c.companyName ? `${c.companyName} (${c.name})` : c.name))} today={today} />
          </section>
        )}

        <div className="two-col">
          <section className="panel pad">
            <h3>Clients without a commission owner</h3>
            {unassigned.length === 0 ? (
              <p className="muted">Every active client has an owner.</p>
            ) : (
              <>
              {canPay && aceUnassigned > 0 && <AssignAceForm executives={executives.filter((e) => e.active).map((e) => ({ id: e.id, name: e.name }))} count={aceUnassigned} defaultDate="2026-01-01" />}
              <ul className="plain">
                {unassigned.map((c) => (
                  <li key={c.id}>
                    <a href={`/clients/${c.stripeSubscriptionId ?? c.id}#commission`}>{c.companyName || c.name}</a>{c.companyName && <span className="muted"> ({c.name})</span>}{" "}
                    <span className="muted">· {STATUS_LABEL[c.status]}</span>
                  </li>
                ))}
              </ul>
              </>
            )}
          </section>
          {(["PARTNER", "AFFILIATE"] as const).map((kind) => {
            const group = executives.filter((e) => e.kind === kind);
            const affiliate = kind === "AFFILIATE";
            return (
              <section className="panel pad" key={kind}>
                <h3>{affiliate ? "Affiliates" : "Executives"}</h3>
                {affiliate && <p className="muted">10% for 12 months on direct (non-ACE) clients. Not on ACE clients. W-9 needed for the 1099.</p>}
                <ul className="plain">
                  {group.map((e) => (
                    <li key={e.id} className="exec-row">
                      <span>{e.name}{affiliate && <> <span className="badge">Affiliate</span></>}{affiliate && e.w9Status !== "RECEIVED" && <span className="form-error"> · W-9 {e.w9Status === "REQUESTED" ? "requested, not received" : "not on file"}</span>}{affiliate && e.w9Status === "RECEIVED" && <span className="muted"> · W-9 received</span>}{!e.active && <span className="muted"> (inactive)</span>}{e.payoutMethod && <span className="muted"> · paid by {e.payoutMethod}{e.payoutDetails ? ` (${e.payoutDetails})` : ""}</span>}</span>
                      {canPay && <AffiliateForm executiveId={e.id} kind={e.kind} w9Status={e.w9Status} />}
                      {canPay && <PayoutForm executiveId={e.id} method={e.payoutMethod ?? ""} details={e.payoutDetails ?? ""} methods={PAYOUT_METHODS} />}
                      {canPay && <MergeExecutiveForm from={{ id: e.id, name: e.name }} others={executives.filter((o) => o.id !== e.id && o.kind === e.kind).map((o) => ({ id: o.id, name: o.name }))} />}
                    </li>
                  ))}
                  {group.length === 0 && <li className="muted">{affiliate ? "No affiliates yet." : "None yet. Add Jose and Albert."}</li>}
                </ul>
                {canPay && <AddExecutiveForm kind={kind} />}
              </section>
            );
          })}
        </div>
      </main>
    </>
  );
}
