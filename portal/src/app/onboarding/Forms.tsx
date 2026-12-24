"use client";

import { useActionState, useState } from "react";
import { startOnboardingAction, removeOnboardingAction, waiveFeeAction, type StartFormResult, resendLinkAction, addToPipelineAction, markStepDoneAction, addFromStripeAction, callHeldAction, callHeldLateAction, callNoShowAction, quickbooksAcceptedAction, quickbooksSkippedAction, assignOwnerAction } from "./actions";

export type AceBatchOption = { id: string; label: string; packages: { id: string; name: string; open: number }[] };

export function NewClientForm(p: { packages: { id: string; name: string; isCustom: boolean }[]; canSetPrices: boolean; aceBatches?: AceBatchOption[]; today?: string }) {
  const [s, action, pending] = useActionState<StartFormResult, FormData>(startOnboardingAction, {});
  const [type, setType] = useState("DIRECT");
  const [batchId, setBatchId] = useState("");
  const batches = p.aceBatches ?? [];
  const batch = batches.find((b) => b.id === batchId);
  const ace = type === "ACE";
  const slotMode = ace && p.aceBatches !== undefined; // Owners and the Super Admin put the client in a slot right here
  return (
    <form action={action} className="inline-form">
      <label>Contact name<input name="name" placeholder="First and last name" required /></label>
      <label>Business / company name<input name="companyName" placeholder="optional" /></label>
      <label>Email<input name="email" type="email" required /></label>
      <label>Phone<input name="phone" placeholder="optional" /></label>
      <label>Type
        <select name="type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="DIRECT">Direct</option>
          <option value="ACE">ACE</option>
        </select>
      </label>
      {slotMode && (
        <>
          <label>ACE batch
            <select name="batchId" value={batchId} onChange={(e) => setBatchId(e.target.value)} required>
              <option value="" disabled>Choose a batch with open slots…</option>
              {batches.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
            </select>
          </label>
          <label>Onboarding (start) date<input name="startOn" type="date" defaultValue={p.today} required /></label>
        </>
      )}
      <label>Package
        <select name="packageId" defaultValue="" key={slotMode ? batchId : "all"} required={ace}>
          {!ace && <option value="">Let the client choose</option>}
          {ace && <option value="" disabled>{slotMode && !batch ? "Choose a batch first" : "Choose the package…"}</option>}
          {slotMode
            ? (batch?.packages ?? []).map((k) => <option key={k.id} value={k.id} disabled={k.open === 0}>{k.name} ({k.open} open)</option>)
            : p.packages.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
        </select>
      </label>
      {ace && !slotMode && <p className="muted">An Owner puts this client in an ACE slot on the ACE page.</p>}
      {p.canSetPrices && (
        <>
          <label>Custom monthly price ($)<input name="customMonthly" type="number" step="0.01" min="0" placeholder="Custom package only" /></label>
          <label>Onboarding fee ($)<input name="onboardingFee" type="number" step="0.01" min="0" placeholder="Package default (0 to waive)" /></label>
        </>
      )}
      <button disabled={pending}>Create and send link</button>
      {s.error && <p className="form-error">{s.error}</p>}
      {s.ok && s.url && <p className="form-ok">Sent{slotMode ? " and placed in their ACE slot" : ""}. Their link: <code>{s.url}</code></p>}
    </form>
  );
}

export function WaiveFeeButton({ onboardingId }: { onboardingId: string }) {
  const [s, action, pending] = useActionState<StartFormResult, FormData>(waiveFeeAction, {});
  if (s.ok) return <span className="muted">Fee waived</span>;
  return (
    <form action={action} style={{ display: "inline" }} onSubmit={(e) => { if (!confirm("Waive this client's onboarding fee? They'll still add a payment method for monthly autopay.")) e.preventDefault(); }}>
      <input type="hidden" name="onboardingId" value={onboardingId} />
      <button className="secondary" disabled={pending} style={{ padding: "2px 8px" }}>Waive fee</button>
      {s.error && <span className="form-error"> {s.error}</span>}
    </form>
  );
}

export function ResendLinkButton({ onboardingId, label = "Resend link" }: { onboardingId: string; label?: string }) {
  const [s, action, pending] = useActionState<StartFormResult & { sentTo?: string }, FormData>(resendLinkAction, {});
  return (
    <form action={action} style={{ display: "block", marginTop: 4 }}>
      <input type="hidden" name="onboardingId" value={onboardingId} />
      <button className="secondary" disabled={pending} style={{ padding: "2px 8px" }}>{pending ? "Sending…" : label}</button>
      {s.ok && <span className="form-ok"> Sent{s.sentTo ? ` to ${s.sentTo}` : ""}.</span>}
      {s.error && <span className="form-error"> {s.error}</span>}
    </form>
  );
}

export function AddToPipelineButton({ clientId }: { clientId: string }) {
  const [s, action, pending] = useActionState<StartFormResult, FormData>(addToPipelineAction, {});
  return (
    <form action={action} style={{ display: "block", marginTop: 6 }}>
      <input type="hidden" name="clientId" value={clientId} />
      <button disabled={pending || s.ok}>{s.ok ? "Added" : pending ? "Adding…" : "Add to onboarding pipeline"}</button>
      {s.error && <span className="form-error"> {s.error}</span>}
    </form>
  );
}

export function MarkStepDoneButton({ onboardingId, stepLabel }: { onboardingId: string; stepLabel: string }) {
  const [s, action, pending] = useActionState<StartFormResult, FormData>(markStepDoneAction, {});
  return (
    <form action={action} style={{ display: "block", marginTop: 4 }} onSubmit={(e) => { if (!confirm(`Mark "${stepLabel}" as done? Use this when it was handled outside the portal (DocuSign, Stripe, a phone call).`)) e.preventDefault(); }}>
      <input type="hidden" name="onboardingId" value={onboardingId} />
      <button className="secondary" disabled={pending} style={{ padding: "2px 8px" }}>{pending ? "Saving…" : "Mark step done"}</button>
      {s.error && <span className="form-error"> {s.error}</span>}
    </form>
  );
}

export function AddFromStripeForm() {
  const [s, action, pending] = useActionState<StartFormResult & { name?: string }, FormData>(addFromStripeAction, {});
  return (
    <form action={action} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      <input name="customerId" placeholder="Stripe customer ID (cus_…)" required style={{ minWidth: 260 }} />
      <button disabled={pending}>{pending ? "Adding…" : "Add to client list and pipeline"}</button>
      {s.ok && <span className="form-ok">Added {s.name}.</span>}
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}

type Confirm = { label: string; action: (s: StartFormResult, f: FormData) => Promise<StartFormResult>; ask: string; secondary?: boolean };
const CONFIRMS: Record<"held" | "heldlate" | "noshow" | "accepted" | "skipped", Confirm> = {
  held: { label: "Call took place", action: callHeldAction, ask: "Confirm the onboarding call took place?" },
  heldlate: { label: "Record: call took place", action: callHeldLateAction, secondary: true, ask: "Record that this client's onboarding call took place? The portal can't check this itself: it will log that you confirmed it." },
  noshow: { label: "No show", action: callNoShowAction, secondary: true, ask: "Mark this client as a no-show? They'll be emailed and texted a link to reschedule right away." },
  accepted: { label: "Invite accepted", action: quickbooksAcceptedAction, ask: "Confirm you accepted this client's QuickBooks invite (in QuickBooks Online)?" },
  skipped: { label: "Skip (not on QuickBooks)", action: quickbooksSkippedAction, secondary: true, ask: "Skip the QuickBooks invite for this client? Use this when they aren't on QuickBooks." },
};

/** Admin, Owner, Super Admin: confirms the onboarding call, a no-show, or the QuickBooks invite. */
export function ConfirmButton({ onboardingId, kind }: { onboardingId: string; kind: keyof typeof CONFIRMS }) {
  const c = CONFIRMS[kind];
  const [s, action, pending] = useActionState<StartFormResult, FormData>(c.action, {});
  return (
    <form action={action} style={{ display: "block", marginTop: 4 }} onSubmit={(e) => { if (!confirm(c.ask)) e.preventDefault(); }}>
      <input type="hidden" name="onboardingId" value={onboardingId} />
      <button className={c.secondary ? "secondary" : undefined} disabled={pending || s.ok} style={{ padding: "2px 8px" }}>{pending ? "Saving…" : s.ok ? "Done" : c.label}</button>
      {s.error && <span className="form-error"> {s.error}</span>}
    </form>
  );
}

export function RemoveOnboardingButton({ onboardingId }: { onboardingId: string }) {
  const [s, action, pending] = useActionState<StartFormResult, FormData>(removeOnboardingAction, {});
  if (s.ok) return <span className="muted">Removed</span>;
  return (
    <form action={action} style={{ display: "block", marginTop: 4 }} onSubmit={(e) => { if (!confirm("Remove this client from the pipeline? This deletes the record and can't be undone. Only possible while they have not paid or been billed.")) e.preventDefault(); }}>
      <input type="hidden" name="onboardingId" value={onboardingId} />
      <button className="secondary" disabled={pending} style={{ padding: "2px 8px" }}>{pending ? "Removing…" : "Remove"}</button>
      {s.error && <span className="form-error"> {s.error}</span>}
    </form>
  );
}

/** Who looks after this onboarding (gets its intake and stuck alerts). "Default" falls back to the owner chosen in Settings. */
export function OwnerSelect({ onboardingId, current, team, defaultName }: { onboardingId: string; current: string | null; team: { id: string; name: string }[]; defaultName: string | null }) {
  const [s, action, pending] = useActionState<StartFormResult, FormData>(assignOwnerAction, {});
  return (
    <form action={action} style={{ display: "block" }}>
      <input type="hidden" name="onboardingId" value={onboardingId} />
      <select name="userId" defaultValue={current ?? ""} disabled={pending} onChange={(e) => e.currentTarget.form?.requestSubmit()} style={{ maxWidth: 130 }}>
        <option value="">{defaultName ? `Default (${defaultName})` : "No one"}</option>
        {team.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
      </select>
      {s.error && <span className="form-error"> {s.error}</span>}
    </form>
  );
}
