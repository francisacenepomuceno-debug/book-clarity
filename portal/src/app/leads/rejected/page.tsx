import { can, requirePermission } from "@/auth/permissions";
import { PortalHeader } from "@/app/PortalHeader";
import { listRejectedLeads } from "@/leads/rejected";
import { formatUsd } from "@/lib/money";
import { fmtDateTime } from "@/lib/format";
import { DeleteRejectedButton, RejectedNoteForm } from "../Forms";

export const dynamic = "force-dynamic";

export default async function RejectedLeadsPage() {
  const viewer = await requirePermission("leads.view");
  const rows = await listRejectedLeads();
  const canNote = can(viewer.role, "leads.add");
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/leads">← Leads</a></p>
        <h2>Rejected leads</h2>
        <p className="muted">Prospects the lead finder sent that didn't meet the rules (Florida or Georgia, a mobile number, an email, revenue of at least $200k a year). Each shows why. If the bot sends the same one again, this row is updated instead of repeated. Leave a note if one should be looked at again.</p>
        {rows.length === 0 ? <section className="panel pad"><p className="muted">Nothing rejected yet.</p></section> : (
          <section className="panel pad">
            <p className="muted">{rows.length} rejected lead{rows.length === 1 ? "" : "s"}, most recent first.</p>
            {rows.map((r) => (
              <div key={r.id} className="panel pad" style={{ marginBottom: 12 }}>
                <p style={{ margin: 0 }}>
                  <span className="plan-badge" style={{ background: "#fdecea", color: "var(--bad)" }}>Rejected</span>{" "}
                  <strong>{r.companyName || r.contactName || r.email || "Unnamed prospect"}</strong>
                  {r.companyName && r.contactName ? <> · {r.contactName}</> : null}
                </p>
                <p className="form-error" style={{ margin: "6px 0" }}>{r.reason}</p>
                <p className="muted" style={{ margin: 0 }}>
                  {[r.email, r.phone, r.website?.replace(/^https?:\/\//, ""), r.trade, r.state, r.estimatedRevenueCents ? `~${formatUsd(r.estimatedRevenueCents)}/yr` : null].filter(Boolean).join(" · ") || "No details sent"}
                </p>
                <p className="muted" style={{ margin: "4px 0" }}>
                  Last sent {fmtDateTime(r.updatedAt)}{r.attempts > 1 ? ` · sent ${r.attempts} times` : ""}{r.sourceTag ? ` · ${r.sourceTag}` : ""}{r.externalId ? ` · id ${r.externalId}` : ""}
                </p>
                {r.notes.length > 0 && (
                  <ul style={{ margin: "6px 0" }}>
                    {r.notes.map((n) => <li key={n.id}>{n.text} <span className="muted">— {n.authorName ?? "someone"}, {fmtDateTime(n.createdAt)}</span></li>)}
                  </ul>
                )}
                {canNote && (<><RejectedNoteForm rejectedId={r.id} /><DeleteRejectedButton rejectedId={r.id} /></>)}
              </div>
            ))}
          </section>
        )}
      </main>
    </>
  );
}
