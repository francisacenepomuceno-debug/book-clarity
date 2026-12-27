"use client";

import { useActionState } from "react";
import { signOutUserAction, type AccountState } from "@/users/actions";

export function SignOutUserButton({ userId, name }: { userId: string; name: string }) {
  const [s, action, pending] = useActionState<AccountState, FormData>(signOutUserAction, {});
  return (
    <form
      action={action}
      style={{ display: "inline" }}
      onSubmit={(e) => {
        if (!window.confirm(`Sign ${name} out on every device? Their password is not changed; they can sign in again.`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="userId" value={userId} />
      <button className="secondary" disabled={pending} style={{ padding: "2px 8px" }}>{pending ? "Signing out…" : "Sign out"}</button>
      {s.ok && <span className="form-ok"> Signed out.</span>}
      {s.error && <span className="form-error"> {s.error}</span>}
    </form>
  );
}
