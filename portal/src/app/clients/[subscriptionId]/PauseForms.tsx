"use client";

import { useActionState } from "react";
import { pauseClientAction, resumePausedClientAction, type PauseState } from "./pause-actions";

export function PauseForm({ clientId }: { clientId: string }) {
  const [s, action, pending] = useActionState<PauseState, FormData>(pauseClientAction, {});
  return (
    <form
      action={action}
      className="inline-form"
      onSubmit={(e) => {
        if (!window.confirm("Pause this client? Stripe stops billing them until you resume, and no commission is expected from them.")) e.preventDefault();
      }}
    >
      <input type="hidden" name="clientId" value={clientId} />
      <label>
        Why (optional)
        <input name="note" maxLength={300} placeholder="e.g. paused until further notice" />
      </label>
      <button disabled={pending}>{pending ? "Pausing…" : "Pause billing"}</button>
      {s.error && <p className="form-error">{s.error}</p>}
    </form>
  );
}

export function UnpauseButton({ clientId }: { clientId: string }) {
  const [s, action, pending] = useActionState<PauseState, FormData>(resumePausedClientAction, {});
  return (
    <form action={action} className="row-form">
      <input type="hidden" name="clientId" value={clientId} />
      <button disabled={pending}>{pending ? "Resuming…" : "Resume billing"}</button>
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}
