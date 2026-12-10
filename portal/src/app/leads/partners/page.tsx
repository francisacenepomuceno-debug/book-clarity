import { can, requirePermission } from "@/auth/permissions";
import { db } from "@/lib/db";
import { PortalHeader } from "@/app/PortalHeader";
import { listPartners } from "@/leads/partners";
import { canWorkPipeline, getLeadSettings } from "@/leads/service";
import { AddPartnerForm, PartnerNotifyToggle, PartnerToggle } from "../Forms";

export const dynamic = "force-dynamic";

export default async function PartnersPage() {
  const viewer = await requirePermission("leads.view");
  const [partners, settings, execs] = await Promise.all([listPartners(), getLeadSettings(), db.executive.findMany({ where: { active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } })]);
  const work = canWorkPipeline(viewer, settings);
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/leads">← Leads</a></p>
        <h2>Referral partners</h2>
        <p className="muted">People who send Book Clarity leads, such as Albert. They are relationships, not deals. Each has a private link: anyone who fills it in becomes a lead credited to that partner (starting at "Pending introduction"), and the partner's executive earns the full 10% commission on it when it becomes a client (change it on the lead if needed).</p>
        {work && (
          <section className="panel pad">
            <h3>Add a partner</h3>
            <AddPartnerForm execs={execs} />
          </section>
        )}
        <section className="panel pad">
          {partners.length === 0 ? <p className="muted">No partners yet.</p> : (
            <table className="wrap">
              <thead><tr><th>Partner</th><th>Contact</th><th>Commission as</th><th>Leads</th><th>New-lead email</th><th>Referral link</th>{work && <th />}</tr></thead>
              <tbody>
                {partners.map((p) => (
                  <tr key={p.id} style={p.active ? undefined : { opacity: 0.55 }}>
                    <td><strong>{p.name}</strong>{!p.active && <div className="muted">switched off</div>}{p.notes && <div className="muted">{p.notes}</div>}</td>
                    <td>{p.email ?? "—"}<div className="muted">{p.phone ?? ""}</div></td>
                    <td>{p.executiveName ?? "—"}</td>
                    <td><a href={`/leads?partner=${p.id}`}>{p.leadCount}</a></td>
                    <td>{work ? <PartnerNotifyToggle partnerId={p.id} notify={p.notifyOwner} /> : p.notifyOwner ? "Emails the owner" : "No email to the owner"}</td>
                    <td>{p.active && can(viewer.role, "leads.add") ? <input readOnly value={p.link} style={{ width: 260 }} /> : "—"}</td>
                    {work && <td><PartnerToggle partnerId={p.id} active={p.active} /></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </main>
    </>
  );
}
