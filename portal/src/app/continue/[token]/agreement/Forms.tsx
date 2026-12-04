"use client";

import { useActionState } from "react";
import { SignaturePad, SignMethod } from "@/app/SignaturePad";
import { continueToPaymentAction, signContinuationAction, type AgreementState } from "./actions";

export function SignContinuationForm(p: { token: string; signerName: string; today: string }) {
  const [s, action, pending] = useActionState<AgreementState, FormData>(signContinuationAction, {});
  return (
    <form action={action} className="stack">
      <input type="hidden" name="token" value={p.token} />
      <label className="check"><input type="checkbox" name="agree" /> I confirm the details above are correct and I agree to the terms above. I understand billing starts after my ACE period ends.</label>
      <SignMethod>
        {(mode) =>
          mode === "draw" ? (
            <SignaturePad name="signatureImage" label={`Signature of ${p.signerName}`} />
          ) : (
            <label>Type your full name to sign ({p.signerName})<input name="signerName" required autoComplete="off" /></label>
          )
        }
      </SignMethod>
      <p className="sign-date"><strong>Date:</strong> {p.today} <span className="muted">(added automatically when you sign)</span></p>
      <p className="muted">By signing and clicking Sign and continue, you sign this agreement electronically. We record the date, time and your IP address. Next you will save your payment method; nothing is charged until your ACE period ends.</p>
      <button disabled={pending}>{pending ? "Signing…" : "Sign and continue"}</button>
      {s.error && <p className="form-error">{s.error}</p>}
    </form>
  );
}

export function ContinueToPaymentForm({ token }: { token: string }) {
  const [s, action, pending] = useActionState<AgreementState, FormData>(continueToPaymentAction, {});
  return (
    <form action={action} className="stack">
      <input type="hidden" name="token" value={token} />
      <button disabled={pending}>Continue to payment setup</button>
      {s.error && <p className="form-error">{s.error}</p>}
    </form>
  );
}
