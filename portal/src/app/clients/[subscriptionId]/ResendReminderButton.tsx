"use client";

import { useActionState } from "react";
import { resendReminderAction, type ReminderResult } from "./reminder-actions";

export function ResendReminderButton({ clientId, subscriptionId }: { clientId: string; subscriptionId?: string }) {
  const [s, action, pending] = useActionState<ReminderResult, FormData>(resendReminderAction, {});
  return (
    <form action={action} className="row-form">
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="subscriptionId" value={subscriptionId ?? ""} />
      <button disabled={pending}>Resend payment reminder</button>
      {s.ok && <span className="muted">Sent to {s.sentTo}.</span>}
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}
