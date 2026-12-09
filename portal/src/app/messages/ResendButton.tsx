"use client";

import { useActionState } from "react";
import { resendNoticeAction, type ResendNoticeResult } from "./actions";

export function ResendButton({ id }: { id: string }) {
  const [s, action, pending] = useActionState<ResendNoticeResult, FormData>(resendNoticeAction, {});
  return (
    <form action={action} className="row-form">
      <input type="hidden" name="id" value={id} />
      <button disabled={pending || s.ok}>{s.ok ? "Resent" : "Resend"}</button>
      {s.ok && <span className="muted">Sent to {s.sentTo}.</span>}
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}
