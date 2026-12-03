"use client";

import { useActionState } from "react";
import { sendIntakeToOfficeAction } from "@/app/onboarding/actions";

export function SendIntakeButton({ onboardingId }: { onboardingId: string }) {
  const [s, action, pending] = useActionState(sendIntakeToOfficeAction, {} as { ok?: boolean; error?: string; sentTo?: string });
  return (
    <form action={action} className="row-form">
      <input type="hidden" name="onboardingId" value={onboardingId} />
      <button disabled={pending}>Email these answers to the office</button>
      {s.ok && <span className="muted">Sent to {s.sentTo}.</span>}
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}
