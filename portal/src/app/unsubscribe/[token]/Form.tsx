"use client";

import { useActionState } from "react";
import { unsubscribeAction, type UnsubResult } from "./actions";

export function UnsubscribeForm({ token, already }: { token: string; already: boolean }) {
  const [s, action, pending] = useActionState<UnsubResult, FormData>(unsubscribeAction, {});
  if (already || s.result === "done" || s.result === "already") return <p>You are unsubscribed. You will not get any more bulk email from Book Clarity.</p>;
  if (s.result === "invalid") return <p>This link isn't valid. Please reply to the email and we will take you off the list.</p>;
  return (
    <form action={action}>
      <input type="hidden" name="token" value={token} />
      <button type="submit" disabled={pending}>{pending ? "Unsubscribing…" : "Unsubscribe"}</button>
    </form>
  );
}
