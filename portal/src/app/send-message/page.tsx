import { requirePermission } from "@/auth/permissions";
import { noticesOn } from "@/settings/launch";
import { ghlConfigured } from "@/ghl/client";
import { PortalHeader } from "@/app/PortalHeader";
import { SendForm } from "./SendForm";

export const dynamic = "force-dynamic";
/** A batch is sent one message after another through GHL; give the send action the same room as the other long jobs. */
export const maxDuration = 300;

export default async function SendMessagePage() {
  const viewer = await requirePermission("reports.view");
  const on = await noticesOn();
  const ghl = ghlConfigured();
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/reports">← Reports</a></p>
        <h2>Send a message to clients</h2>
        <p className="muted">Sends your own wording to a chosen list of clients through GHL, by email and by text when the client has a phone number. Preview first: nothing is sent until you confirm. Each send is recorded on the Notifications page.</p>
        {!on && <p className="form-error">Client notices are off (Launch page), so nothing can be sent yet.</p>}
        {!ghl && <p className="form-error">GHL is not configured, so nothing can be sent yet.</p>}
        <SendForm />
      </main>
    </>
  );
}
