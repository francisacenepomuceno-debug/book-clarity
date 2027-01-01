import { can, requirePermission } from "@/auth/permissions";
import { CANCEL_KINDS, CANCEL_KIND_LABELS } from "@/billing/cancelNote";
import { PortalHeader } from "@/app/PortalHeader";
import { GROUP_DESCRIPTIONS, dueText, isLeaving, loadBiweekly, type PackageRow } from "@/reports/biweekly";
import { REPORT_TO } from "@/reports/biweeklySend";
import { formatUsd } from "@/lib/money";
import { fmtDate } from "@/lib/format";
import { CancelNoteForm } from "./CancelNoteForm";
import { SendForm } from "./SendForm";

export const dynamic = "force-dynamic";

export default async function BiweeklyPage() {
  const viewer = await requirePermission("reports.view");
  const r = await loadBiweekly();
  const canEdit = can(viewer.role, "clients.cancel");
  const kinds = CANCEL_KINDS.map((k) => ({ value: k, label: CANCEL_KIND_LABELS[k] }));
  const row = (k: string, c: number) => (
    <tr><td>{k}</td><td className="num">{formatUsd(c)}</td><td className="num">{formatUsd(c * 12)}</td></tr>
  );
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/reports">← Reports</a></p>
        <h2>Bi-weekly account status report</h2>
        <p className="muted">As of {fmtDate(r.generatedAt)}. Built live from Stripe and the portal each time you open it.</p>
        <section className="panel pad">
          <p>
            <a className="btn" href="/reports/biweekly/pdf">Download PDF</a>
          </p>
          <SendForm to={REPORT_TO} />
          <p className="muted">The email has the totals and a link to the PDF. Whoever opens the link has to be signed in to the portal.</p>
        </section>
        <section className="panel pad">
          <h3>Potential monthly revenue</h3>
          <table>
            <thead><tr><th></th><th className="num">Monthly</th><th className="num">Annualized</th></tr></thead>
            <tbody>
              {row(`Current active revenue (${r.active.length} clients)`, r.totals.activeCents)}
              {row(`Pending additional revenue (${r.pending.length})`, r.totals.pendingCents)}
              {row(`ACE clients not on direct bill yet (${r.ace.length})`, r.totals.aceCents)}
              {row("Total potential monthly revenue", r.totals.totalCents)}
            </tbody>
          </table>
        </section>
        <section className="panel pad">
          <h3>{r.forecast.monthLabel} forecast</h3>
          <table>
            <tbody>
              <tr><td>Expected (active billing as usual, ACE continuing)</td><td className="num">{formatUsd(r.forecast.confirmedCents)}</td></tr>
              <tr><td>Possible (pending, past due or at risk, ACE undecided)</td><td className="num">{formatUsd(r.forecast.possibleCents)}</td></tr>
              <tr><td>Best case</td><td className="num">{formatUsd(r.forecast.bestCaseCents)}</td></tr>
              <tr><td>Not billing: ending or not continuing ({r.forecast.lostCount})</td><td className="num">{formatUsd(r.forecast.lostCents)}</td></tr>
            </tbody>
          </table>
          {[r.forecastThisMonth, r.forecast].map((fc) => (
            <div key={fc.monthLabel}>
              <h4>Week by week: {fc.monthLabel}</h4>
              <table>
                <thead><tr><th>Week (Monday to Sunday)</th><th className="num">Clients billing</th><th className="num">Expected</th><th className="num">Possible</th><th className="num">Best case</th></tr></thead>
                <tbody>
                  {fc.weeks.map((w) => (
                    <tr key={w.label} className={w.past ? "muted" : undefined}><td>{w.label}{w.past ? " (past)" : ""}</td><td className="num">{w.clients}</td><td className="num">{formatUsd(w.expectedCents)}</td><td className="num">{formatUsd(w.possibleCents)}</td><td className="num">{formatUsd(w.bestCents)}</td></tr>
                  ))}
                  {fc.undated.clients > 0 && <tr><td>Not dated yet (pending clients)</td><td className="num">{fc.undated.clients}</td><td className="num">{formatUsd(0)}</td><td className="num">{formatUsd(fc.undated.cents)}</td><td className="num">{formatUsd(fc.undated.cents)}</td></tr>}
                  <tr><td><strong>Total</strong></td><td className="num"><strong>{fc.rows.length}</strong></td><td className="num"><strong>{formatUsd(fc.confirmedCents)}</strong></td><td className="num"><strong>{formatUsd(fc.possibleCents)}</strong></td><td className="num"><strong>{formatUsd(fc.bestCaseCents)}</strong></td></tr>
                </tbody>
              </table>
            </div>
          ))}
          {[r.forecastThisMonth, r.forecast].map((fc) => (
            <div key={`clients-${fc.monthLabel}`}>
              <h4>Clients and payments by week: {fc.monthLabel}</h4>
              {[...fc.weeks.map((w) => ({ label: w.label + (w.past ? " (past)" : ""), items: w.items, cents: w.bestCents })), { label: "Not dated yet", items: fc.undated.items, cents: fc.undated.cents }].filter((g) => g.items.length).map((g) => (
                <table key={g.label}>
                  <thead><tr><th>{g.label}: client</th><th>Business</th><th>Plan</th><th className="num">Payment</th><th>Bill date</th><th>Basis</th></tr></thead>
                  <tbody>
                    {g.items.map((x) => (
                      <tr key={`${x.client}-${x.business}-${x.monthlyCents}`}><td>{x.client}</td><td>{x.business}</td><td>{x.plan}</td><td className="num">{formatUsd(x.monthlyCents)}</td><td>{x.billDate ? fmtDate(x.billDate) : "To be set"}</td><td>{x.priceNote ? `${x.basis} (price change: ${x.priceNote})` : x.basis}</td></tr>
                    ))}
                    <tr><td><strong>Week total</strong></td><td /><td /><td className="num"><strong>{formatUsd(g.cents)}</strong></td><td /><td /></tr>
                  </tbody>
                </table>
              ))}
            </div>
          ))}
          {r.forecast.rows.some((f) => f.priceNote) && (
            <>
              <h4>Scheduled price changes counted in the forecast</h4>
              <ul>
                {r.forecast.rows.filter((f) => f.priceNote).map((f, i) => <li key={i}>{f.client}{f.business && f.business !== f.client ? ` (${f.business})` : ""}: {f.priceNote}, from {fmtDate(f.billDate)}</li>)}
              </ul>
            </>
          )}
          <p className="muted">The PDF lists every client expected to bill, with the date and basis.</p>
        </section>
        <section className="panel pad">
          <h3>Cancelled or not continuing ({r.cancelled.length})</h3>
          {r.cancelled.length === 0 ? <p className="muted">Nobody cancelled or chose not to continue.</p> : (
            <table>
              <thead><tr><th>Client</th><th>Business</th><th>Plan</th><th className="num">Monthly rate</th><th>Type</th><th>Requested</th><th>Ends / ended</th><th>Offboarding</th><th>Notes</th>{canEdit && <th></th>}</tr></thead>
              <tbody>
                {r.cancelled.map((c, i) => <tr key={i}><td>{c.client}</td><td>{c.business}</td><td>{c.plan}</td><td className="num">{formatUsd(c.monthlyCents)}</td><td>{c.kind}</td><td>{c.requestedAt ? fmtDate(c.requestedAt) : "Not recorded"}</td><td>{fmtDate(c.date)}</td><td>{c.offboarding ? <a href="/offboarding">{c.offboarding}</a> : isLeaving(c) && c.subscriptionId ? "Not started" : ""}</td><td>{c.reason}</td>{canEdit && <td>{c.subscriptionId ? <CancelNoteForm subscriptionId={c.subscriptionId} requestedOn={c.requestedAt ? c.requestedAt.toISOString().slice(0, 10) : ""} kind={c.noteKind ?? "CANCELLED"} note={c.reason} kinds={kinds} /> : null}</td>}</tr>)}
              </tbody>
            </table>
          )}
          {canEdit && r.hiddenCancelled.length > 0 && (
            <>
              <h4>Hidden from this table ({r.hiddenCancelled.length})</h4>
              <p className="muted">Marked as a price change, not a cancellation. Edit one to show it again.</p>
              <table>
                <thead><tr><th>Client</th><th>Business</th><th>Ended</th><th>Notes</th><th></th></tr></thead>
                <tbody>
                  {r.hiddenCancelled.map((c, i) => (
                    <tr key={i}><td>{c.client}</td><td>{c.business}</td><td>{fmtDate(c.date)}</td><td>{c.reason}</td><td>{c.subscriptionId ? <CancelNoteForm subscriptionId={c.subscriptionId} requestedOn={c.requestedAt ? c.requestedAt.toISOString().slice(0, 10) : ""} kind={c.noteKind ?? "CANCELLED"} note={c.reason} kinds={kinds} /> : null}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </section>
        <section className="panel pad">
          <h3>Packages</h3>
          <table>
            <thead>
              <tr><th rowSpan={2}>Package</th><th colSpan={2} className="num">Active</th><th colSpan={2} className="num">Pending</th><th colSpan={2} className="num">ACE</th><th colSpan={2} className="num">All three</th></tr>
              <tr>{["Clients", "Revenue", "Clients", "Revenue", "Clients", "Revenue", "Clients", "Revenue"].map((h, i) => <th key={i} className="num">{h}</th>)}</tr>
            </thead>
            <tbody>
              {r.packages.map((p) => (
                <tr key={p.name}>
                  <td>{p.name}</td>
                  {[p.active, p.pending, p.ace, p].flatMap((t, i) => [<td key={`c${i}`} className="num">{t.clients}</td>, <td key={`r${i}`} className="num">{formatUsd(t.cents)}</td>])}
                </tr>
              ))}
              <tr>
                <td><strong>Total</strong></td>
                {[(p: PackageRow) => p.active, (p: PackageRow) => p.pending, (p: PackageRow) => p.ace, (p: PackageRow) => p].flatMap((pick, i) => [
                  <td key={`c${i}`} className="num"><strong>{r.packages.reduce((n, p) => n + pick(p).clients, 0)}</strong></td>,
                  <td key={`r${i}`} className="num"><strong>{formatUsd(r.packages.reduce((n, p) => n + pick(p).cents, 0))}</strong></td>,
                ])}
              </tr>
            </tbody>
          </table>
          <ul className="muted" style={{ marginTop: 10 }}>
            {GROUP_DESCRIPTIONS.map((g) => <li key={g.label}><strong>{g.label}:</strong> {g.text}</li>)}
          </ul>
        </section>
        <section className="panel pad">
          <h3>Active clients ({r.active.length})</h3>
          <table>
            <thead><tr><th>Client</th><th>Business</th><th>Plan</th><th className="num">Monthly rate</th><th>Last payment</th><th>Upcoming invoice</th><th>Status</th><th>Notes</th></tr></thead>
            <tbody>
              {r.active.map((x, i) => (
                <tr key={i}><td>{x.client}</td><td>{x.business}</td><td>{x.plan}</td><td className="num">{formatUsd(x.monthlyCents)}</td><td>{fmtDate(x.lastPaid)}</td><td>{dueText(x) ?? fmtDate(x.nextInvoice)}</td><td>{x.status}</td><td>{x.notes}</td></tr>
              ))}
            </tbody>
          </table>
        </section>
      </main>
    </>
  );
}
