"use client";

import { useActionState } from "react";
import { setPhoneAction, type AccountState } from "@/users/actions";

export function PhoneForm({ userId, phone }: { userId: string; phone: string }) {
  const [s, action, pending] = useActionState<AccountState, FormData>(setPhoneAction, {});
  return (
    <form action={action} style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
      <input type="hidden" name="userId" value={userId} />
      <input name="phone" type="tel" defaultValue={phone} placeholder="none" aria-label="Mobile number" style={{ width: 140 }} />
      <button className="secondary" disabled={pending} style={{ padding: "2px 8px" }}>Save</button>
      {s.ok && <span className="form-ok">Saved</span>}
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}
