"use client";

import { useActionState } from "react";
import { cancelClientAction, keepSubscriptionAction, type CancelState } from "./cancel-actions";

export function CancelForm({ clientId, options, reasons }: { clientId: string; options: { value: string; label: string }[]; reasons: string[] }) {
  const [s, action, pending] = useActionState<CancelState, FormData>(cancelClientAction, {});
  return (
    <form
      action={action}
      className="inline-form"
      onSubmit={(e) => {
        const now = (e.currentTarget.elements.namedItem("when") as RadioNodeList).value === "now";
        const msg = now
          ? "Cancel immediately? Stripe ends it now with no refund or proration. This can't be undone."
          : "Cancel at the end of the paid period? They keep service until then, and you can undo it before that date.";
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
      <fieldset>
        <legend>When</legend>
        <label><input type="radio" name="when" value="period_end" defaultChecked /> At the end of the paid period (recommended)</label>
        <label><input type="radio" name="when" value="now" /> Cancel immediately: no refund or proration; unpaid bills stay open</label>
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
      <button disabled={pending}>{pending ? "Cancelling…" : "Cancel subscription"}</button>
      {s.error && <p className="form-error">{s.error}</p>}
      {s.ok && s.message && <p className="muted">{s.message}</p>}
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
