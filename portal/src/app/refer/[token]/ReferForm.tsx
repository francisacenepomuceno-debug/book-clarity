"use client";

import { useActionState } from "react";
import { referAction, type ReferResult } from "./actions";

export function ReferForm({ token, partnerName }: { token: string; partnerName: string }) {
  const [s, action, pending] = useActionState<ReferResult, FormData>(referAction, {});
  if (s.ok) return <p className="form-ok">Thank you! Book Clarity will reach out to them. {partnerName} has been credited.</p>;
  return (
    <form action={action} className="card" style={{ maxWidth: 440 }}>
      <input type="hidden" name="token" value={token} />
      <div style={{ position: "absolute", left: "-9999px" }} aria-hidden="true"><input name="website_url" tabIndex={-1} autoComplete="off" /></div>
      <label>Their name<input name="contactName" required autoComplete="off" /></label>
      <label>Their business<input name="companyName" autoComplete="off" /></label>
      <label>Email<input name="email" type="email" autoComplete="off" /></label>
      <label>Mobile phone<input name="phone" type="tel" autoComplete="off" /></label>
      <label>Anything we should know?<input name="note" autoComplete="off" /></label>
      <p className="muted">An email or a phone number is needed.</p>
      <button disabled={pending}>Send referral</button>
      {s.error && <p className="form-error">{s.error}</p>}
    </form>
  );
}
