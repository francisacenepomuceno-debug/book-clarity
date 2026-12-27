"use client";

import { useActionState } from "react";
import type { OnboardingSettings } from "@/settings/onboarding";
import { saveOnboardingSettingsAction, type SettingsResult } from "./actions";

export function OnboardingSettingsForm(p: { settings: OnboardingSettings; owners: { id: string; name: string }[]; team: { id: string; name: string }[] }) {
  const [s, action, pending] = useActionState<SettingsResult, FormData>(saveOnboardingSettingsAction, {});
  return (
    <form action={action} className="stack-form" style={{ gap: 14 }}>
      <label>Countersigner (receives each signed agreement to countersign)
        <select name="countersignerUserId" defaultValue={p.settings.countersignerUserId}>
          <option value="">First Owner</option>
          {p.owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </label>
      <label>Default onboarding owner (gets the intake-submitted and stuck-client alerts for any onboarding that has no owner of its own; empty = no alerts for those)
        <select name="defaultOwnerUserId" defaultValue={p.settings.defaultOwnerUserId}>
          <option value="">None</option>
          {p.team.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </label>
      <label>Send a copy of every fully signed agreement to (leave empty for none)
        <input name="contractCopyEmail" type="email" defaultValue={p.settings.contractCopyEmail} placeholder="info@book-clarity.com" />
      </label>
      <label>Email clients send their QuickBooks accountant invite to (the email of Book Clarity's own QuickBooks Online account; clients are asked to invite this address as their accountant; empty = no QuickBooks invite email)
        <input name="quickbooksInviteEmail" type="email" defaultValue={p.settings.quickbooksInviteEmail} placeholder="accounting@book-clarity.com" />
      </label>
      <label>Email for Stripe webhook alerts (when Stripe's payment news stops reaching the portal; leave empty to email every Owner and the Super Admin)
        <input name="alertEmail" type="email" defaultValue={p.settings.alertEmail} placeholder="info@book-clarity.com" />
      </label>
      <label>Company mailing address (printed at the bottom of every bulk lead email with an unsubscribe link; bulk lead email stays off until this is set)
        <input name="mailingAddress" defaultValue={p.settings.mailingAddress} placeholder="Street, City, State ZIP" />
      </label>
      <label>Onboarding call booking link (GHL calendar)
        <input name="calendarUrl" defaultValue={p.settings.calendarUrl} placeholder="https://…" />
      </label>
      <label>GHL calendar ID (the portal then sees each new client's booked call, its time, reschedules and cancellations)
        <input name="ghlCalendarId" defaultValue={p.settings.ghlCalendarId} placeholder="e.g. 9Vg4xxxxxxxxxxxxxxxx" />
      </label>
      <label>Suspend unpaid clients after (days since the first failed payment)
        <input name="suspendAfterDays" type="number" min={7} max={120} defaultValue={p.settings.suspendAfterDays} />
      </label>
      <label>Questionnaire. One question per line: <code>Question | type | required | if: Earlier question = Answer</code>. Types: text (default), <code>long</code>, <code>number</code>, <code>yesno</code> (answers YES / NO), <code>choice: A; B; C</code>. A line starting <code>## </code> is a section heading and <code>&gt; </code> a note. The <code>if:</code> part shows a follow-up only for that answer and must match the earlier question exactly.
        <textarea name="intakeQuestions" rows={16} defaultValue={p.settings.intakeQuestions} style={{ fontFamily: "monospace" }} />
      </label>
      <button disabled={pending}>Save</button>
      {s.error && <p className="form-error">{s.error}</p>}
      {s.ok && <p className="form-ok">Saved.</p>}
    </form>
  );
}
