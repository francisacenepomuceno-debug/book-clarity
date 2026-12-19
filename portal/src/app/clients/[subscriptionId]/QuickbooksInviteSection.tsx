"use client";

import { useActionState } from "react";
import { sendQuickbooksInviteAction } from "@/app/onboarding/actions";

/** Admin, Owner, Super Admin: asks the client (email and text) to invite Book Clarity to their QuickBooks as their accountant. */
export function QuickbooksInviteSection({ clientId }: { clientId: string }) {
  const [s, action, pending] = useActionState(sendQuickbooksInviteAction, {} as { ok?: boolean; error?: string; sentTo?: string });
  return (
    <section className="panel pad">
      <h3>QuickBooks invite</h3>
      <p className="muted">Emails and texts this client a request to invite Book Clarity to their QuickBooks Online as their accountant. Each click sends a new message, so it also works as a reminder. They reply once the invite is sent.</p>
      <form action={action} className="row-form" onSubmit={(e) => { if (!confirm("Send this client the QuickBooks invite request now?")) e.preventDefault(); }}>
        <input type="hidden" name="clientId" value={clientId} />
        <button disabled={pending}>{pending ? "Sending…" : "Send QuickBooks invite request"}</button>
        {s.ok && <span className="form-ok">Sent to {s.sentTo}.</span>}
        {s.error && <span className="form-error">{s.error}</span>}
      </form>
    </section>
  );
}
