"use client";

import { useActionState } from "react";
import { refundInvoiceAction, type RefundState } from "./refund-actions";

export function RefundForm({ invoiceId, amount }: { invoiceId: string; amount: string }) {
  const [s, action, pending] = useActionState<RefundState, FormData>(refundInvoiceAction, {});
  return (
    <form
      action={action}
      className="row-form"
      onSubmit={(e) => {
        if (!window.confirm(`Refund ${amount} in full to the client's card or bank account? This moves real money and can't be undone. Their commission for it is taken back.`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="invoiceId" value={invoiceId} />
      {s.ok ? <span className="muted">{s.message}</span> : <button disabled={pending}>{pending ? "Refunding…" : "Refund in full"}</button>}
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}
