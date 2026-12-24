import { requirePermission } from "@/auth/permissions";
import { noticesOn } from "@/settings/launch";
import { ghlConfigured } from "@/ghl/client";
import { PortalHeader } from "@/app/PortalHeader";
import { db } from "@/lib/db";
import { formatEastern } from "@/notify/scheduled";
import { SendForm } from "./SendForm";
import { cancelScheduledAction, sendScheduledNowAction } from "./actions";

export const dynamic = "force-dynamic";
/** A batch is sent one message after another through GHL; give the send action the same room as the other long jobs. */
export const maxDuration = 300;

export default async function SendMessagePage() {
  const viewer = await requirePermission("reports.view");
  const on = await noticesOn();
  const ghl = ghlConfigured();
  const scheduled = await db.scheduledBulk.findMany({ orderBy: { sendAt: "desc" }, take: 20, select: { id: true, batch: true, sendAt: true, status: true, total: true, result: true } });
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/reports">← Reports</a></p>
        <h2>Send a message to clients</h2>
        <p className="muted">Sends your own wording to a chosen list of clients through GHL, by email and by text when the client has a phone number. Preview first: nothing is sent until you confirm. Each send is recorded on the Notifications page.</p>
        {!on && <p className="form-error">Client notices are off (Launch page), so nothing can be sent yet.</p>}
        {!ghl && <p className="form-error">GHL is not configured, so nothing can be sent yet.</p>}
        {scheduled.length > 0 && (
          <section className="panel pad">
            <h3>Scheduled batches</h3>
            <table className="table">
              <thead><tr><th>Batch</th><th>Sends at</th><th>Messages</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {scheduled.map((b) => {
                  const r = (b.result ?? {}) as { sent?: number; failed?: number; skipped?: number; notSent?: number; waiting?: string };
                  return (
                    <tr key={b.id}>
                      <td>{b.batch}</td>
                      <td>{formatEastern(b.sendAt)}</td>
                      <td>{b.total}</td>
                      <td>
                        {b.status}
                        {r.sent !== undefined && <span className="muted"> · {r.sent} sent{r.failed ? `, ${r.failed} failed` : ""}{r.skipped ? `, ${r.skipped} skipped` : ""}{r.notSent ? `, ${r.notSent} not sent` : ""}</span>}
                        {r.waiting && <span className="form-error"> · waiting: {r.waiting}</span>}
                      </td>
                      <td>
                        {b.status === "SCHEDULED" && (
                          <>
                            <form action={sendScheduledNowAction} className="inline-form"><input type="hidden" name="id" value={b.id} /><button className="secondary">Send now</button></form>
                            <form action={cancelScheduledAction} className="inline-form"><input type="hidden" name="id" value={b.id} /><button className="secondary">Cancel</button></form>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="muted">The portal checks for due batches every 15 minutes, so a batch can go out up to 15 minutes after its time. "Send now" sends it straight away.</p>
          </section>
        )}
        <SendForm />
      </main>
    </>
  );
}
