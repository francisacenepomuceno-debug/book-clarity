"use client";

import { useActionState } from "react";
import { refundInvoiceAction, type RefundState } from "./refund-actions";

/** Refund in full, or (when the bill has a card fee) everything except the card fee, which Book Clarity keeps. */
export function RefundForm({ invoiceId, amount, withoutFee }: { invoiceId: string; amount: string; withoutFee?: { amount: string; fee: string } }) {
  const [s, action, pending] = useActionState<RefundState, FormData>(refundInvoiceAction, {});
  const confirm = (e: React.FormEvent<HTMLFormElement>) => {
    const keepFee = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "1";
    const msg = keepFee
      ? `Refund ${withoutFee!.amount} to the client's card or bank account and keep the ${withoutFee!.fee} card fee? This moves real money and can't be undone. Their commission for it is taken back.`
      : `Refund ${amount} in full, card fee included, to the client's card or bank account? This moves real money and can't be undone. Their commission for it is taken back.`;
    if (!window.confirm(msg)) e.preventDefault();
  };
  return (
    <form action={action} className="row-form" onSubmit={confirm}>
      <input type="hidden" name="invoiceId" value={invoiceId} />
      {s.ok ? (
        <span className="muted">{s.message}</span>
      ) : (
        <>
          <button name="keepFee" value="0" disabled={pending}>{pending ? "Refunding…" : "Refund in full"}</button>
          {withoutFee && <button name="keepFee" value="1" disabled={pending} title={`Keeps the ${withoutFee.fee} card fee`}>Refund {withoutFee.amount} (keep card fee)</button>}
        </>
      )}
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}
