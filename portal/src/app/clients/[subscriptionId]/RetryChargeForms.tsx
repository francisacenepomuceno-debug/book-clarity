"use client";

import { useActionState } from "react";
import { retryInvoiceAction, type RetryState } from "./retry-actions";

export function RetryChargeForm({ invoiceId, amount }: { invoiceId: string; amount: string }) {
  const [s, action, pending] = useActionState<RetryState, FormData>(retryInvoiceAction, {});
  return (
    <form
      action={action}
      className="row-form"
      onSubmit={(e) => {
        if (!window.confirm(`Charge ${amount} to the client's saved payment method now?`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <button disabled={pending}>{pending ? "Charging…" : `Charge ${amount} again`}</button>
      {s.ok && s.message && <span className="muted">{s.message}</span>}
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}
