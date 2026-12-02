"use client";

import { useActionState } from "react";
import { resetUserAction, type CreateUserState } from "@/users/actions";
import { CredentialsCard } from "@/users/ui/CredentialsCard";

export function ResetUserButton({ userId, name, loginUrl }: { userId: string; name: string; loginUrl: string }) {
  const [state, action, pending] = useActionState<CreateUserState, FormData>(resetUserAction, {});
  return (
    <>
      <form
        action={action}
        style={{ display: "inline" }}
        onSubmit={(e) => {
          if (!window.confirm(`Give ${name} a new temporary password? Their old password stops working. The new one is shown once, for you to share privately.`)) e.preventDefault();
        }}
      >
        <input type="hidden" name="userId" value={userId} />
        <button className="secondary" disabled={pending} style={{ padding: "2px 8px" }}>{pending ? "Resetting…" : "New password"}</button>
        {state.error && <span className="form-error"> {state.error}</span>}
      </form>
      {state.created && <CredentialsCard c={state.created} loginUrl={loginUrl} />}
    </>
  );
}
