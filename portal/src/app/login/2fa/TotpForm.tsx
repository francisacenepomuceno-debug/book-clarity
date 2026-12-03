"use client";

import { useActionState } from "react";
import { sendEmailCodeAction, sendTextCodeAction, verifyTotpAction, type FormState, type TextState } from "@/auth/actions";

export function TotpForm({ canText, hasApp }: { canText: boolean; hasApp: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(verifyTotpAction, {});
  const [text, sendText, sending] = useActionState<TextState, FormData>(async () => sendTextCodeAction(), {});
  const [mail, sendMail, mailing] = useActionState<TextState, FormData>(async () => sendEmailCodeAction(), {});
  return (
    <>
      <form action={action}>
        <label>
          Code
          <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required />
        </label>
        {state.error && <p className="form-error">{state.error}</p>}
        <button disabled={pending}>{pending ? "Checking…" : "Verify"}</button>
      </form>
      {canText && (
        <form action={sendText} style={{ marginTop: 12 }}>
          <button type="submit" className="secondary" disabled={sending}>{sending ? "Sending…" : hasApp ? "Text me a code instead" : "Text me a code"}</button>
          {text.sentTo && <p className="form-ok">Code sent to {text.sentTo}. It works for 10 minutes.</p>}
          {text.error && <p className="form-error">{text.error}</p>}
        </form>
      )}
      <form action={sendMail} style={{ marginTop: 12 }}>
        <button type="submit" className="secondary" disabled={mailing}>{mailing ? "Sending…" : "Email me a code"}</button>
        {mail.sentTo && <p className="form-ok">Code emailed to {mail.sentTo}. It works for 10 minutes.</p>}
        {mail.error && <p className="form-error">{mail.error}</p>}
      </form>
    </>
  );
}
