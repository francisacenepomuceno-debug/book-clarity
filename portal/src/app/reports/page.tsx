import { Fragment } from "react";
import { requirePermission } from "@/auth/permissions";
import { parsePeriod, periodOf, previous, type Period, type PeriodKind } from "@/domain/periods";
import { ACCOUNTING, READING_GUIDE, REPORTS, REPORT_ABOUT, buildTables, mrrTrend } from "@/reports/export";
import { formatUsd } from "@/lib/money";
import { PortalHeader } from "@/app/PortalHeader";
import { BarTrend } from "./BarTrend";

export const dynamic = "force-dynamic";
const TZ = process.env.BUSINESS_TZ ?? "America/New_York";
const KINDS: { kind: PeriodKind; label: string }[] = [
  { kind: "week", label: "Week" },
  { kind: "month", label: "Month" },
  { kind: "year", label: "Year" },
];

/** $12.3k style, for the small labels above each bar. */
function compactUsd(cents: number): string {
  const d = cents / 100;
  if (d >= 1000) return `$${(d / 1000).toFixed(d >= 10000 ? 0 : 1)}k`;
  return `$${Math.round(d)}`;
}

function shortLabel(p: Period) {
  if (p.kind === "year") return p.key;
  if (p.kind === "month") return p.start.toLocaleDateString("en-US", { timeZone: TZ, month: "short" });
  return p.start.toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" });
}

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ period?: string; key?: string }> }) {
  const viewer = await requirePermission("reports.view");
  const q = await searchParams;
  const kind: PeriodKind = q.period === "week" || q.period === "year" ? q.period : "month";
  const now = new Date();
  let period: Period;
  try {
    period = q.key ? parsePeriod(kind, q.key, TZ) : periodOf(kind, now, TZ);
  } catch {
    period = periodOf(kind, now, TZ);
  }
  const prev = previous(period);
  const next = periodOf(kind, period.end, TZ);
  const href = (p: Period) => `/reports?period=${p.kind}&key=${p.key}`;
  const dl = (report: string, format: "csv" | "pdf") => `/api/reports/${report}?period=${period.kind}&key=${period.key}&format=${format}`;

  const [sections, trend] = await Promise.all([
    Promise.all([...REPORTS, ...ACCOUNTING].map(async (r) => ({ ...r, tables: await buildTables(r.key, period, now) }))),
    mrrTrend(period, now),
  ]);

  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/">← Dashboard</a></p>
        <h2>Reports</h2>
        <details className="help-box" open>
          <summary>How to read these reports</summary>
          <ul>
            {READING_GUIDE.map((g) => <li key={g}>{g}</li>)}
            <li>Times are in {TZ.replace("_", " ")} time. A refund counts in the same time as the payment it gives back.</li>
          </ul>
        </details>
        <section className="panel pad report-bar">
          <nav className="tabs">
            {KINDS.map((k) => (
              <a key={k.kind} href={`/reports?period=${k.kind}`} className={k.kind === kind ? "active" : ""}>{k.label}</a>
            ))}
            <a href="/reports/biweekly">Bi-weekly report</a>
          </nav>
          <div className="period-nav">
            <a href={href(prev)} aria-label="Previous period">←</a>
            <strong>{period.label}</strong>
            {next.start <= now ? <a href={href(next)} aria-label="Next period">→</a> : <span className="muted">→</span>}
          </div>
          <div className="downloads">
            Everything: <a href={dl("all", "csv")}>CSV</a> · <a href={dl("all", "pdf")}>PDF</a> · <a href="/api/clients/export">Client list (CSV)</a> · <a href="/payment-links">Payment update links</a> · <a href="/send-message">Send a message to clients</a>
          </div>
        </section>

        {sections.map((s) => (
          <Fragment key={s.key}>
          {s.key === ACCOUNTING[0].key && <h2 id="accounting">Accounting</h2>}
          <section className="panel pad" id={s.key}>
            <div className="section-head">
              <h3>{s.title}</h3>
              <span className="downloads"><a href={dl(s.key, "csv")}>CSV</a> · <a href={dl(s.key, "pdf")}>PDF</a></span>
            </div>
            {REPORT_ABOUT[s.key] && <p className="report-about">{REPORT_ABOUT[s.key]}</p>}
            {s.key === "active-mrr" && (
              <div className="two-col">
                <BarTrend title="Active clients" points={trend.map((t) => ({ label: t.label, short: shortLabel(t.period), value: t.active, display: String(t.active), partial: t.partial, live: t.live }))} />
                <BarTrend title="Monthly recurring revenue" points={trend.map((t) => ({ label: t.label, short: shortLabel(t.period), value: t.mrrCents, display: formatUsd(t.mrrCents), compact: compactUsd(t.mrrCents), partial: t.partial, live: t.live }))} />
              </div>
            )}
            {s.tables.map((t) => (
              <div key={t.title} className="report-table">
                {s.tables.length > 1 && <h4>{t.title}</h4>}
                {t.help && t.help.length > 0 && (
                  <ul className="table-help">
                    {t.help.map((h) => <li key={h}>{h}</li>)}
                  </ul>
                )}
                {t.rows.length === 0 ? (
                  <p className="muted">Nothing to show.</p>
                ) : (
                  <table>
                    <thead><tr>{t.columns.map((c, j) => <th key={c} className={j > 0 ? "num" : ""}>{c}</th>)}</tr></thead>
                    <tbody>
                      {t.rows.map((r, i) => (
                        <tr key={i} className={/^Total/.test(r[0]) ? "total" : ""}>{r.map((c, j) => <td key={j} className={j > 0 ? "num" : ""}>{c}</td>)}</tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </section>
          </Fragment>
        ))}
      </main>
    </>
  );
}
