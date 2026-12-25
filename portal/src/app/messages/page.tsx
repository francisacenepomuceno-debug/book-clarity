import { can, requirePermission } from "@/auth/permissions";
import { ResendAllButton, ResendButton } from "./ResendButton";
import { messageLog } from "@/notify/log";
import { noticesOn } from "@/settings/launch";
import { ghlConfigured } from "@/ghl/client";
import { PortalHeader } from "@/app/PortalHeader";

export const dynamic = "force-dynamic";
const TZ = process.env.BUSINESS_TZ ?? "America/New_York";
const STATUSES = ["SENT", "SKIPPED", "FAILED"] as const;
const LABEL: Record<string, string> = { SENT: "Sent", SKIPPED: "Not sent", FAILED: "Failed", PENDING: "In progress" };
const BADGE: Record<string, string> = { SENT: "CURRENT", SKIPPED: "UNPAID", FAILED: "PAST_DUE", PENDING: "UNPAID" };
const when = (d: Date) => d.toLocaleString("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default async function MessagesPage({ searchParams }: { searchParams: Promise<{ status?: string; q?: string }> }) {
  const viewer = await requirePermission("audit.view");
  const q = await searchParams;
  const status = STATUSES.find((s) => s === q.status);
  const search = q.q?.trim() ?? "";
  const link = (s?: string) => `/messages${s || search ? "?" : ""}${[s ? `status=${s}` : "", search ? `q=${encodeURIComponent(search)}` : ""].filter(Boolean).join("&")}`;
  const [{ rows, counts, total }, on] = await Promise.all([messageLog({ status, q: search }), noticesOn()]);
  const connected = ghlConfigured();

  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/">← All clients</a></p>
        <h2>Messages</h2>
        <p className="muted">Every email and text the portal tried to send to clients and staff, and why any weren't sent.</p>
        {(!on || !connected) && (
          <section className="panel pad">
            <strong>Messages are not going out yet.</strong>
            <ul>
              {!connected && <li>GHL isn't connected. Add <code>GHL_API_TOKEN</code> and <code>GHL_LOCATION_ID</code> in Vercel, then redeploy.</li>}
              {!on && <li>Client notices are off. Turn them on from the <a href="/settings/launch">Launch</a> page (Super Admin).</li>}
            </ul>
          </section>
        )}
        <form action="/messages" style={{ margin: "12px 0" }}>
          {status && <input type="hidden" name="status" value={status} />}
          <input name="q" type="search" defaultValue={search} style={{ width: "100%", maxWidth: 480 }} placeholder="Search by client, email, phone, subject, message text or type…" aria-label="Search messages" />
          {search && <> <a href={link(status)} className="muted">Clear search</a></>}
        </form>
        <section className="kpis">
          <a href={link()} className={`kpi ${!status ? "active" : ""}`}><div className="label">All</div><div className="value">{total}</div></a>
          {STATUSES.map((s) => (
            <a key={s} href={link(s)} className={`kpi ${status === s ? "active" : ""}`}>
              <div className="label">{LABEL[s]}</div>
              <div className="value">{counts[s] ?? 0}</div>
            </a>
          ))}
        </section>
        {(status === "SKIPPED" || status === "FAILED") && can(viewer.role, "ace.manage") && (() => {
          const ids = rows.filter((r) => (r.subject || r.smsText)).map((r) => r.id);
          return ids.length > 0 ? (
            <section className="panel pad">
              {on && connected ? <ResendAllButton ids={ids} /> : <span className="muted">Turn Client notices on (Launch page) before resending, or they will be skipped again.</span>}
            </section>
          ) : null;
        })()}
        <section className="panel">
          <table className="wrap">
            <thead><tr><th>When</th><th>Message</th><th>Client</th><th>To</th><th>Status</th></tr></thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={5} className="muted">{search ? `No messages match "${search}".` : "No messages yet."}</td></tr>}
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{when(r.at)}</td>
                  <td>
                    <details className="msg-detail">
                      <summary>{r.kindLabel}</summary>
                      {r.subject || r.smsText ? (
                        <div className="msg-body">
                          {r.subject && (
                            <>
                              <div className="muted">Email subject</div>
                              <strong>{r.subject}</strong>
                              {/* Sandboxed: the saved email is shown exactly as sent, with no scripts. */}
                              <iframe title={`${r.kindLabel} email`} sandbox="" srcDoc={r.bodyHtml ?? ""} style={{ width: "100%", height: 320, border: "1px solid var(--line, #d0d5dd)", borderRadius: 6, background: "#fff", marginTop: 6 }} />
                            </>
                          )}
                          {r.smsText && (
                            <>
                              <div className="muted" style={{ marginTop: 8 }}>Text message</div>
                              <div style={{ whiteSpace: "pre-wrap" }}>{r.smsText}</div>
                            </>
                          )}
                        </div>
                      ) : (
                        <div className="muted msg-body">The text of this message wasn&apos;t saved (it was sent before the portal kept copies). New messages show their full text here.</div>
                      )}
                    </details>
                  </td>
                  <td>{r.clientId ? <a href={`/clients/${r.clientId}`}>{r.clientName ?? "Client"}</a> : "—"}</td>
                  <td>{r.to ?? "—"}{r.status === "SENT" && r.channels ? <div className="muted">{r.channels.replace(",", " + ")}</div> : null}</td>
                  <td>
                    <span className={`badge s-${BADGE[r.status] ?? "UNPAID"}`}>{LABEL[r.status] ?? r.status}</span>
                    {r.why && <div className="muted">{r.why}{r.status === "FAILED" && r.attempts ? ` (${r.attempts} attempt${r.attempts === 1 ? "" : "s"})` : ""}</div>}
                    {(r.status === "FAILED" || r.status === "SKIPPED") && (r.subject || r.smsText) && can(viewer.role, "ace.manage") && <ResendButton id={r.id} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </main>
    </>
  );
}
