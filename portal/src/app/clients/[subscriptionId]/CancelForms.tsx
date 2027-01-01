"use client";

import { useActionState } from "react";
import { cancelClientAction, clientStayingAction, keepSubscriptionAction, type CancelState } from "./cancel-actions";

export function CancelForm({ clientId, options, reasons, today }: { clientId: string; options: { value: string; label: string }[]; reasons: string[]; today: string }) {
  const [s, action, pending] = useActionState<CancelState, FormData>(cancelClientAction, {});
  return (
    <form
      action={action}
      className="inline-form"
      onSubmit={(e) => {
        const f = e.currentTarget.elements;
        const now = (f.namedItem("when") as RadioNodeList).value === "now";
        const refund = (f.namedItem("refund") as RadioNodeList).value === "REFUND" ? "with a refund" : "with no refund";
        const msg = now
          ? `Cancel immediately, ${refund}? Stripe ends it now with no proration. This can't be undone, and the team is emailed.`
          : `Record that the client asked to cancel, ${refund}? Stripe ends it at the end of the current period, the offboarding opens, and the team is emailed. You can undo it with "Client is staying".`;
        if (!window.confirm(msg)) e.preventDefault();
      }}
    >
      <input type="hidden" name="clientId" value={clientId} />
      {options.length > 1 && (
        <label>
          Package
          <select name="subscriptionId" defaultValue={options[0].value}>
            {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
      )}
      {options.length === 1 && <input type="hidden" name="subscriptionId" value={options[0].value} />}
      <label>Day they asked to cancel<input name="requestedOn" type="date" defaultValue={today} max={today} required /></label>
      <fieldset>
        <legend>Refund</legend>
        <label><input type="radio" name="refund" value="NO_REFUND" required /> No refund</label>
        <label><input type="radio" name="refund" value="REFUND" /> With refund (made afterwards with Refund in full)</label>
      </fieldset>
      <label>
        Why
        <select name="reason" defaultValue="" required>
          <option value="" disabled>Choose…</option>
          {reasons.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </label>
      <label>
        Note (optional)
        <input name="note" maxLength={300} />
      </label>
      <details>
        <summary>More options</summary>
        <fieldset>
          <legend>When it ends</legend>
          <label><input type="radio" name="when" value="period_end" defaultChecked /> At the end of the current period (recommended)</label>
          <label><input type="radio" name="when" value="now" /> Cancel immediately: no proration; unpaid bills stay open</label>
        </fieldset>
      </details>
      <button disabled={pending}>{pending ? "Saving…" : "Client asked to cancel"}</button>
      {s.error && <p className="form-error">{s.error}</p>}
      {s.ok && s.message && <p className="muted">{s.message}</p>}
    </form>
  );
}

export function StayingButton({ offboardingId }: { offboardingId: string }) {
  const [s, action, pending] = useActionState<CancelState, FormData>(clientStayingAction, {});
  return (
    <form action={action} className="row-form" onSubmit={(e) => { if (!window.confirm("The client decided to stay? This calls the offboarding off and takes back the scheduled cancellation.")) e.preventDefault(); }}>
      <input type="hidden" name="offboardingId" value={offboardingId} />
      <button className="secondary" disabled={pending || s.ok}>{pending ? "Saving…" : "Client is staying"}</button>
      {s.error && <span className="form-error"> {s.error}</span>}
      {s.ok && s.message && <span className="muted"> {s.message}</span>}
    </form>
  );
}

export function KeepButton({ clientId, subscriptionId }: { clientId: string; subscriptionId: string }) {
  const [s, action, pending] = useActionState<CancelState, FormData>(keepSubscriptionAction, {});
  return (
    <form action={action} className="row-form">
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="subscriptionId" value={subscriptionId} />
      <button disabled={pending}>{pending ? "Keeping…" : "Keep subscription"}</button>
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}
