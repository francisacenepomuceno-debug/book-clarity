"use client";

import { useActionState } from "react";
import { resendInviteAction, type InviteState } from "@/users/actions";
import { CredentialsCard } from "@/users/ui/CredentialsCard";

export function ResendInviteButton({ userId, name, loginUrl }: { userId: string; name: string; loginUrl: string }) {
  const [state, action, pending] = useActionState<InviteState, FormData>(resendInviteAction, {});
  return (
    <>
      <form
        action={action}
        style={{ display: "inline" }}
        onSubmit={(e) => {
          if (!window.confirm(`Email ${name} a new invite? Their password is reset to a new temporary one and their old password stops working.`)) e.preventDefault();
        }}
      >
        <input type="hidden" name="userId" value={userId} />
        <button className="secondary" disabled={pending} style={{ padding: "2px 8px" }}>{pending ? "Sending…" : "Resend invite"}</button>
        {state.error && <span className="form-error"> {state.error}</span>}
      </form>
      {state.emailed === "sent" && <p className="form-ok">Invite emailed to {name}. The details are below in case you also want to share them yourself.</p>}
      {state.emailed === "not_sent" && <p className="form-error">The email didn't go out (Client notices may be off, or GHL isn't set up). Share the details below with {name} privately.</p>}
      {state.created && <CredentialsCard c={state.created} loginUrl={loginUrl} />}
    </>
  );
}
