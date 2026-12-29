"use client";

import { useActionState } from "react";
import { sendBiweeklyAction, type SendResult } from "./actions";

export function SendForm({ to }: { to: string }) {
  const [s, action, pending] = useActionState<SendResult, FormData>(() => sendBiweeklyAction(), {});
  return (
    <form action={action} className="inline-form" onSubmit={(e) => { if (!confirm(`Email the report to ${to}?`)) e.preventDefault(); }}>
      <button disabled={pending}>{pending ? "Sending..." : `Send report to ${to}`}</button>
      {s.ok && <span className="form-ok"> Sent to {s.to}.</span>}
      {s.error && <p className="form-error">{s.error}</p>}
    </form>
  );
}
