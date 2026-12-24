import { requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { paymentLinkRows } from "@/clients/paymentLinks";
import { baseUrl } from "@/notify/payments";
import { PortalHeader } from "@/app/PortalHeader";

export const dynamic = "force-dynamic";

export default async function PaymentLinksPage() {
  const viewer = await requirePermission("reports.view");
  let rows: Awaited<ReturnType<typeof paymentLinkRows>> | null = null;
  try {
    rows = await paymentLinkRows(baseUrl());
  } catch {
    rows = null;
  }
  if (rows) await writeAudit({ actorId: viewer.id, action: "payment_links_viewed", entity: "Client", entityId: "bulk", after: { count: rows.length } });
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/reports">← Reports</a></p>
        <h2>Payment update links</h2>
        <p className="muted">
          Each client's own link to update their card or switch to a bank account: the same link the past-due reminders carry. Use it as the "Update payment method" button in an email you send by hand. Anyone holding a link can open that one client's payment-update page (nothing else in their account), so keep this list private. Opening or downloading it is logged.
        </p>
        {rows === null ? (
          <p className="form-error">Links can't be created until AUTH_SECRET is set to a real value of 32 or more characters.</p>
        ) : (
          <>
            <p><a href="/api/clients/payment-links">Download all {rows.length} (CSV)</a></p>
            <table className="table">
              <thead>
                <tr><th>Company</th><th>Contact</th><th>Email</th><th>Package</th><th>Link</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.clientId}>
                    <td>{r.company || "-"}</td>
                    <td>{r.contact}</td>
                    <td>{r.email || "-"}</td>
                    <td>{r.packageName || "-"}</td>
                    <td style={{ wordBreak: "break-all" }}><a href={r.accountLink || r.link}>{r.accountLink || r.link}</a>{r.accountLink ? <div className="muted">This account only</div> : <div className="muted">Whole customer (no subscription on file)</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </main>
    </>
  );
}
