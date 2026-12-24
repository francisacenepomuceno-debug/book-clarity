"use client";

import { useActionState } from "react";
import { resendBulkAction, resendNoticeAction, type ResendBulkResult, type ResendNoticeResult } from "./actions";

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

/** Resends every message shown (Not sent or Failed). Asks first, and says how many. */
export function ResendAllButton({ ids }: { ids: string[] }) {
  const [s, action, pending] = useActionState<ResendBulkResult, FormData>(resendBulkAction, {});
  return (
    <form
      action={action}
      className="row-form"
      onSubmit={(e) => {
        if (!window.confirm(`Send ${Math.min(ids.length, 60)} message${ids.length === 1 ? "" : "s"} to these clients now, with the wording they had? Messages already resent are skipped.`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="ids" value={ids.join(",")} />
      <button disabled={pending}>{pending ? "Sending…" : `Resend all ${ids.length} shown`}</button>
      {s.message && <span className="muted">{s.message}</span>}
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}
