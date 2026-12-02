"use client";

import { useActionState } from "react";
import { updateDetailsAction, type DetailsFormState } from "./company-actions";

export function ContactDetailsForm(p: { clientId: string; subscriptionId: string; name: string; email: string; phone: string; companyName: string; sharedWith: number; inOnboarding: boolean }) {
  const [s, action, pending] = useActionState<DetailsFormState, FormData>(updateDetailsAction, {});
  return (
    <form action={action} className="inline-form" style={{ flexWrap: "wrap" }}>
      <input type="hidden" name="clientId" value={p.clientId} />
      <input type="hidden" name="subscriptionId" value={p.subscriptionId} />
      <label className="grow">Contact name<input name="name" defaultValue={p.name} required /></label>
      <label className="grow">Email<input name="email" type="email" defaultValue={p.email} required /></label>
      <label className="grow">Phone<input name="phone" defaultValue={p.phone} placeholder="optional" /></label>
      <label className="grow">Company name<input name="companyName" defaultValue={p.companyName} placeholder="optional" /></label>
      <button disabled={pending}>Save details</button>
      {p.sharedWith > 0 && <p className="muted" style={{ flexBasis: "100%", margin: 0 }}>The contact (name, email, phone) is shared with {p.sharedWith} other {p.sharedWith === 1 ? "company" : "companies"} on the same Stripe account, so it changes for all of them. The company name is only this one.</p>}
      {s.ok && (
        <p className="form-ok" style={{ flexBasis: "100%", margin: 0 }}>
          Saved{s.emailChanged && p.inOnboarding ? ". The email changed: go to Onboarding and press “Resend link” to send the link to the new address." : "."}
        </p>
      )}
      {s.error && <p className="form-error" style={{ flexBasis: "100%", margin: 0 }}>{s.error}</p>}
    </form>
  );
}
