"use client";

import { useActionState } from "react";
import { setCheckAction, startOffboardingAction, updateDetailsAction, withdrawAction, type FormResult } from "./actions";

type Team = { id: string; name: string }[];

export function StartForm({ clients, team, today }: { clients: { id: string; label: string }[]; team: Team; today: string }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(startOffboardingAction, {});
  return (
    <form action={action} className="inline-form">
      <label>Client
        <select name="clientId" required defaultValue="">
          <option value="" disabled>Choose a client…</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
      </label>
      <label>Day they asked to cancel<input name="requestedOn" type="date" defaultValue={today} max={today} required /></label>
      <label>Refund
        <select name="refund" required defaultValue="">
          <option value="" disabled>Choose…</option>
          <option value="NO_REFUND">No refund</option>
          <option value="REFUND">With refund</option>
        </select>
      </label>
      <label>Refund note<input name="refundNote" placeholder="optional: amount, reason" /></label>
      <label>Last service date<input name="lastServiceDate" type="date" /></label>
      <label>Last month to close<input name="lastCloseMonth" type="month" /></label>
      <label>Bookkeeping Manager
        <select name="ownerUserId" defaultValue=""><option value="">No one yet</option>{team.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
      </label>
      <button disabled={pending}>{pending ? "Saving…" : "Start offboarding"}</button>
      {s.error && <span className="form-error">{s.error}</span>}
      {s.ok && <span className="muted">Started.</span>}
    </form>
  );
}

/** One cancelled client with no offboarding yet: the dates are filled in from the portal's records; pick refund or not and start. */
export function MissingForm({ clientId, requestedOn, endsOn, today, team }: { clientId: string; requestedOn: string; endsOn: string; today: string; team: Team }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(startOffboardingAction, {});
  return (
    <form action={action} className="inline-form">
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="lastServiceDate" value={endsOn} />
      <input type="hidden" name="lastCloseMonth" value={endsOn.slice(0, 7)} />
      <label>Day they asked<input name="requestedOn" type="date" defaultValue={requestedOn} max={today} required /></label>
      <label>Refund
        <select name="refund" required defaultValue="">
          <option value="" disabled>Choose…</option>
          <option value="NO_REFUND">No refund</option>
          <option value="REFUND">With refund</option>
        </select>
      </label>
      <label>Bookkeeping Manager
        <select name="ownerUserId" defaultValue=""><option value="">No one yet</option>{team.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
      </label>
      <button disabled={pending}>{pending ? "Saving…" : "Start offboarding"}</button>
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}

export function CheckBox({ offboardingId, item, label, checked, note, disabled }: { offboardingId: string; item: string; label: string; checked: boolean; note: string | null; disabled: boolean }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(setCheckAction, {});
  return (
    <form action={action} style={{ display: "block" }}>
      <input type="hidden" name="offboardingId" value={offboardingId} />
      <input type="hidden" name="item" value={item} />
      <input type="hidden" name="on" value={checked ? "0" : "1"} />
      <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontWeight: 400 }}>
        <input type="checkbox" checked={checked} disabled={disabled || pending} onChange={(e) => e.currentTarget.form?.requestSubmit()} />
        <span>{label}{note && <span className="muted"> · {note}</span>}</span>
      </label>
      {s.error && <span className="form-error"> {s.error}</span>}
    </form>
  );
}

export function DetailsForm(p: { offboardingId: string; lastServiceDate: string; lastCloseMonth: string; ownerUserId: string; notes: string; team: Team }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(updateDetailsAction, {});
  return (
    <form action={action} className="inline-form">
      <input type="hidden" name="offboardingId" value={p.offboardingId} />
      <label>Last service date<input name="lastServiceDate" type="date" defaultValue={p.lastServiceDate} /></label>
      <label>Last month to close<input name="lastCloseMonth" type="month" defaultValue={p.lastCloseMonth} /></label>
      <label>Bookkeeping Manager
        <select name="ownerUserId" defaultValue={p.ownerUserId}><option value="">No one yet</option>{p.team.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
      </label>
      <label>Notes<input name="notes" defaultValue={p.notes} style={{ minWidth: 260 }} /></label>
      <button className="secondary" disabled={pending}>{pending ? "Saving…" : "Save"}</button>
      {s.error && <span className="form-error">{s.error}</span>}
      {s.ok && <span className="muted">Saved.</span>}
    </form>
  );
}

export function WithdrawButton({ offboardingId }: { offboardingId: string }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(withdrawAction, {});
  return (
    <form action={action} style={{ display: "inline" }} onSubmit={(e) => { if (!confirm("The client decided to stay? This calls the offboarding off.")) e.preventDefault(); }}>
      <input type="hidden" name="offboardingId" value={offboardingId} />
      <button className="secondary" disabled={pending || s.ok}>{pending ? "Saving…" : "Client is staying"}</button>
      {s.error && <span className="form-error"> {s.error}</span>}
      {s.message && <span className="muted"> {s.message}</span>}
    </form>
  );
}
