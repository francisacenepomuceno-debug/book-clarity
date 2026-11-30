import { requirePermission } from "@/auth/permissions";
import { searchClients } from "@/clients/search";
import { STATUS_LABEL } from "@/domain/clientStatus";
import { PortalHeader } from "@/app/PortalHeader";

export const dynamic = "force-dynamic";

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const viewer = await requirePermission("clients.view");
  const q = ((await searchParams).q ?? "").trim();
  const rows = await searchClients(q);
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <h2>Search</h2>
        <p className="muted">{q ? <>Clients matching <strong>{q}</strong></> : "Type a company, contact, email or phone number in the box at the top."}</p>
        {q && (
          <section className="panel">
            <table>
              <thead><tr><th>Company</th><th>Contact</th><th>Email</th><th>Package</th><th>Type</th><th>Status</th></tr></thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={6} className="muted">No clients match.</td></tr>}
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td><a href={`/clients/${c.stripeSubscriptionId ?? c.id}`}><strong>{c.companyName || c.name}</strong></a></td>
                    <td>{c.companyName ? c.name : <span className="muted">—</span>}</td>
                    <td>{c.email ?? "—"}</td>
                    <td>{c.package?.name ?? "—"}</td>
                    <td>{c.type === "ACE" ? "ACE" : "Direct"}</td>
                    <td><span className={`badge s-${c.status}`}>{STATUS_LABEL[c.status]}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
      </main>
    </>
  );
}
