"use client";

import { useActionState } from "react";
import { changePasswordAction, updateAccountAction, type AccountState } from "@/users/actions";
import { PasswordInput } from "@/app/PasswordInput";

export function DetailsForm({ name, email, phone, canText }: { name: string; email: string; phone: string; canText: boolean }) {
  const [s, action, pending] = useActionState<AccountState, FormData>(updateAccountAction, {});
  return (
    <form action={action} className="inline-form" style={{ flexWrap: "wrap" }}>
      <label className="grow">Name<input name="name" defaultValue={name} required /></label>
      <label className="grow">Sign-in email<input name="email" type="email" defaultValue={email} required /></label>
      {canText && <label className="grow">Mobile <span className="muted" style={{ fontWeight: 400 }}>(for text sign-in codes)</span><input name="phone" type="tel" defaultValue={phone} placeholder="none" /></label>}
      <label className="grow">Current password <span className="muted" style={{ fontWeight: 400 }}>(only to change the email{canText ? " or mobile" : ""})</span><PasswordInput name="currentPassword" autoComplete="current-password" /></label>
      <button disabled={pending}>Save details</button>
      {s.ok && <p className="form-ok" style={{ flexBasis: "100%", margin: 0 }}>Saved.</p>}
      {s.error && <p className="form-error" style={{ flexBasis: "100%", margin: 0 }}>{s.error}</p>}
    </form>
  );
}

export function PasswordForm() {
  const [s, action, pending] = useActionState<AccountState, FormData>(changePasswordAction, {});
  return (
    <form action={action} className="inline-form" style={{ flexWrap: "wrap" }}>
      <label className="grow">Current password<PasswordInput name="currentPassword" autoComplete="current-password" required /></label>
      <label className="grow">New password <span className="muted" style={{ fontWeight: 400 }}>(12+ characters)</span><PasswordInput name="newPassword" autoComplete="new-password" required minLength={12} /></label>
      <label className="grow">New password again<PasswordInput name="confirm" autoComplete="new-password" required minLength={12} /></label>
      <button disabled={pending}>Change password</button>
      {s.ok && <p className="form-ok" style={{ flexBasis: "100%", margin: 0 }}>Password changed. Use it next time you sign in.</p>}
      {s.error && <p className="form-error" style={{ flexBasis: "100%", margin: 0 }}>{s.error}</p>}
    </form>
  );
}
