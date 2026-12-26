"use client";

import { useActionState, useState } from "react";
import { importLeadsAction, addLeadAction, addNoteAction, addRejectedNoteAction, deleteRejectedAction, emailWeeklyAction, addPartnerAction, backfillCommissionAction, bulkEmailAction, convertLeadAction, leadSettingsAction, moveStageAction, togglePartnerAction, togglePartnerNotifyAction, updateLeadAction, type LeadFormResult } from "./actions";
import { STAGES } from "@/leads/domain";

type Opt = { id: string; name: string };
const useForm = (a: (s: LeadFormResult, f: FormData) => Promise<LeadFormResult>) => useActionState<LeadFormResult, FormData>(a, {});
const Msg = ({ s }: { s: LeadFormResult }) => (
  <>
    {s.error && <p className="form-error">{s.error}</p>}
    {s.ok && s.message && <p className="form-ok">{s.message}</p>}
    {s.warning && <p className="form-error">{s.warning}</p>}
  </>
);

const CLIENT_REFERRAL = "__client";
const OTHER_REFERRAL = "__other";

export function AddLeadForm({ partners, clients }: { partners: Opt[]; clients: Opt[] }) {
  const [s, action, pending] = useForm(addLeadAction);
  const [by, setBy] = useState("");
  return (
    <form action={action} className="inline-form" key={s.ok ? s.id : "new"}>
      <label>Contact name<input name="contactName" placeholder="First and last name" required /></label>
      <label>Company<input name="companyName" placeholder="optional" /></label>
      <label>Email<input name="email" type="email" /></label>
      <label>Mobile phone<input name="phone" type="tel" placeholder="(305) 555-0142" /></label>
      <label>Website<input name="website" placeholder="optional" /></label>
      <label>Referred by
        <select name={by === CLIENT_REFERRAL || by === OTHER_REFERRAL ? undefined : "partnerId"} value={by} onChange={(e) => setBy(e.target.value)}>
          <option value="">Nobody (we found them)</option>
          {partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          <option value={CLIENT_REFERRAL}>One of our clients…</option>
          <option value={OTHER_REFERRAL}>Someone else (type their name)…</option>
        </select>
      </label>
      {by === CLIENT_REFERRAL && (
        <label>Which client?
          <select name="referredByClientId" defaultValue="" required>
            <option value="" disabled>Choose the client</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      )}
      {by === OTHER_REFERRAL && (
        <label>Name of the referrer
          <input name="referredByName" placeholder="Who sent them to us?" required maxLength={120} />
        </label>
      )}
      {(by === CLIENT_REFERRAL || by === OTHER_REFERRAL) && (
        <>
          <label className="check"><input type="checkbox" name="referrerEarns" /> They earn commission if this lead becomes a client</label>
          <label>Their rate (%)<input name="referrerRate" type="number" min="1" max="30" step="0.5" defaultValue="10" style={{ width: 80 }} /></label>
          <label>Pay commission to<input name="referrerPayee" placeholder="blank = the referrer's name" /></label>
        </>
      )}
      <label className="grow">Note<input name="note" placeholder="Where you met, what they need…" /></label>
      <button disabled={pending}>Add lead</button>
      <Msg s={s} />
      {s.ok && <p className="form-ok">Added. <a href={`/leads/${s.id}`}>Open the lead</a>{by === CLIENT_REFERRAL || by === OTHER_REFERRAL ? " The pipeline owner has been emailed the details." : ""}</p>}
    </form>
  );
}

export function MoveStageForm({ leadId, stage, compact }: { leadId: string; stage: string; compact?: boolean }) {
  const [s, action, pending] = useForm(moveStageAction);
  return (
    <form action={action} className="inline-form" style={compact ? { margin: 0, flexWrap: "nowrap" } : undefined}>
      <input type="hidden" name="leadId" value={leadId} />
      <label>{compact ? <span className="muted">Move to</span> : "Move to"}
        <select name="stage" defaultValue={stage}>{STAGES.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
      </label>
      <label>Reason (Lost)<input name="reason" placeholder="e.g. Not now" /></label>
      {!compact && <label className="grow">Note<input name="note" placeholder="optional" /></label>}
      <button disabled={pending}>Move</button>
      <Msg s={s} />
    </form>
  );
}

export function NoteForm({ leadId }: { leadId: string }) {
  const [s, action, pending] = useForm(addNoteAction);
  return (
    <form action={action} className="inline-form" key={s.ok ? "done" : "form"}>
      <input type="hidden" name="leadId" value={leadId} />
      <label className="grow">Add a note<input name="text" placeholder="Called, left voicemail…" required /></label>
      <button disabled={pending}>Save note</button>
      <Msg s={s} />
    </form>
  );
}

export function EmailWeeklyButton() {
  const [s, action, pending] = useForm(emailWeeklyAction);
  return (
    <form action={action} onSubmit={(e) => { if (!window.confirm("Email this update to every Owner and the Super Admin?")) e.preventDefault(); }}>
      <button disabled={pending}>{pending ? "Sending…" : "Email this update"}</button>
      <Msg s={s} />
    </form>
  );
}

export function RejectedNoteForm({ rejectedId }: { rejectedId: string }) {
  const [s, action, pending] = useForm(addRejectedNoteAction);
  return (
    <form action={action} className="inline-form" key={s.ok ? "done" : "form"}>
      <input type="hidden" name="rejectedId" value={rejectedId} />
      <label className="grow">Add a note<input name="text" placeholder="Why it was right to skip, or that it should be re-sent…" required /></label>
      <button disabled={pending}>Save note</button>
      <Msg s={s} />
    </form>
  );
}

export function DeleteRejectedButton({ rejectedId }: { rejectedId: string }) {
  const [s, action, pending] = useForm(deleteRejectedAction);
  return (
    <form action={action} style={{ display: "inline" }} onSubmit={(e) => { if (!window.confirm("Remove this from the rejected list? Its notes go with it.")) e.preventDefault(); }}>
      <input type="hidden" name="rejectedId" value={rejectedId} />
      <button className="secondary" disabled={pending} style={{ padding: "2px 8px" }}>Remove</button>
      <Msg s={s} />
    </form>
  );
}

export type LeadValues = { id: string; contactName: string; companyName: string; email: string; phone: string; website: string; nextFollowUpOn: string; discountNote: string; shares: { executiveId: string; ratePercent: number }[] };

export function EditLeadForm({ lead, execs }: { lead: LeadValues; execs: Opt[] }) {
  const [s, action, pending] = useForm(updateLeadAction);
  return (
    <form action={action} className="inline-form">
      <input type="hidden" name="leadId" value={lead.id} />
      <label>Contact name<input name="contactName" defaultValue={lead.contactName} required /></label>
      <label>Company<input name="companyName" defaultValue={lead.companyName} /></label>
      <label>Email<input name="email" type="email" defaultValue={lead.email} /></label>
      <label>Mobile phone<input name="phone" type="tel" defaultValue={lead.phone} /></label>
      <label>Website<input name="website" defaultValue={lead.website} /></label>
      <label>Follow up on<input name="nextFollowUpOn" type="date" defaultValue={lead.nextFollowUpOn} /></label>
      <label className="grow">Discount / fee-waiver agreed (a note; nothing is applied automatically)<input name="discountNote" defaultValue={lead.discountNote} placeholder="e.g. Onboarding fee waived, agreed by Jose on Dec 7" /></label>
      <fieldset style={{ flexBasis: "100%", border: "1px solid var(--line)", borderRadius: 8 }}>
        <legend className="muted">Commission if they become a client (usually 10% in total)</legend>
        <div className="inline-form" style={{ margin: 0 }}>
          {[0, 1, 2].map((i) => (
            <span key={i} style={{ display: "contents" }}>
              <label>Person<input name={`person${i + 1}`} list="commission-people" autoComplete="off" placeholder="Pick or type a name" defaultValue={execs.find((e) => e.id === lead.shares[i]?.executiveId)?.name ?? ""} /></label>
              <label>Rate (%)<input name={`rate${i + 1}`} type="number" step="0.01" min="0" max="30" defaultValue={lead.shares[i]?.ratePercent ?? ""} /></label>
            </span>
          ))}
          <datalist id="commission-people">{execs.map((e) => <option key={e.id} value={e.name} />)}</datalist>
        </div>
      </fieldset>
      <button disabled={pending}>Save changes</button>
      <Msg s={s} />
      {s.ok && <p className="form-ok">Saved.</p>}
    </form>
  );
}

export function ConvertForm({ leadId, packages }: { leadId: string; packages: Opt[] }) {
  const [s, action, pending] = useForm(convertLeadAction);
  return (
    <form action={action} className="inline-form">
      <input type="hidden" name="leadId" value={leadId} />
      <label>Package
        <select name="packageId" defaultValue=""><option value="">Let the client choose</option>{packages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      </label>
      <button disabled={pending}>Start onboarding</button>
      <Msg s={s} />
      {s.ok && <p className="form-ok">Onboarding started and the link was sent. Their link: <code>{s.url}</code></p>}
    </form>
  );
}

export function AddPartnerForm({ execs }: { execs: Opt[] }) {
  const [s, action, pending] = useForm(addPartnerAction);
  return (
    <form action={action} className="inline-form" key={s.ok ? "done" : "form"}>
      <label>Name<input name="name" required /></label>
      <label>Email<input name="email" type="email" placeholder="optional" /></label>
      <label>Phone<input name="phone" type="tel" placeholder="optional" /></label>
      <label>Earns commission as
        <select name="executiveId" defaultValue=""><option value="">Nobody (no commission)</option>{execs.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
      </label>
      <label className="grow">Notes<input name="notes" placeholder="optional" /></label>
      <button disabled={pending}>Add partner</button>
      <Msg s={s} />
    </form>
  );
}

export function PartnerToggle({ partnerId, active }: { partnerId: string; active: boolean }) {
  const [s, action, pending] = useForm(togglePartnerAction);
  return (
    <form action={action} style={{ display: "inline" }}>
      <input type="hidden" name="partnerId" value={partnerId} />
      <input type="hidden" name="active" value={active ? "0" : "1"} />
      <button disabled={pending} className="linklike">{active ? "Switch off" : "Switch on"}</button>
      {s.error && <span className="form-error"> {s.error}</span>}
    </form>
  );
}

export function SettingsForm({ users, execs, ownerUserId, ownerExecutiveId, botCommission }: { users: Opt[]; execs: Opt[]; ownerUserId: string; ownerExecutiveId: string; botCommission: string }) {
  const [s, action, pending] = useForm(leadSettingsAction);
  return (
    // The form snaps back to its default values after every save; keying on the saved values makes it show them.
    <form action={action} className="inline-form" key={`${ownerUserId}|${ownerExecutiveId}|${botCommission}`}>
      <label>Pipeline owner (works the leads)
        <select name="ownerUserId" defaultValue={ownerUserId}><option value="">Any Owner</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
      </label>
      <label>Owner earns commission as
        <select name="ownerExecutiveId" defaultValue={ownerExecutiveId}><option value="">Nobody</option>{execs.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
      </label>
      <label>Commission on bot leads
        <select name="botCommission" defaultValue={botCommission}>
          <option value="">The owner, 10% (default)</option>
          {execs.map((e) => <option key={e.id} value={`exec:${e.id}`}>{e.name} only, 10%</option>)}
          {execs.flatMap((a, i) => execs.slice(i + 1).map((b) => <option key={`${a.id}-${b.id}`} value={`split:${a.id},${b.id}`}>Split: {a.name} 5% + {b.name} 5%</option>))}
        </select>
      </label>
      <button disabled={pending}>Save</button>
      <Msg s={s} />
      {s.ok && <p className="form-ok">Saved.</p>}
    </form>
  );
}

export function BackfillCommissionForm({ count }: { count: number }) {
  const [s, action, pending] = useForm(backfillCommissionAction);
  return (
    <form action={action} className="inline-form">
      <button disabled={pending || count === 0}>{count === 0 ? "No leads need it" : `Set commission on ${count} lead${count === 1 ? "" : "s"}`}</button>
      <Msg s={s} />
    </form>
  );
}

export function BulkEmailForm({ filter, count }: { filter: Record<string, string | undefined>; count: number }) {
  const [s, action, pending] = useForm(bulkEmailAction);
  return (
    <form action={action} className="inline-form">
      {Object.entries(filter).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
      <label className="grow">Subject<input name="subject" required /></label>
      <label className="grow" style={{ flexBasis: "100%" }}>Message (each lead is greeted by first name)<textarea name="message" rows={4} required style={{ font: "inherit", padding: 8, border: "1px solid var(--line)", borderRadius: 6 }} /></label>
      <label style={{ flexDirection: "row", alignItems: "center", display: "flex", gap: 6 }}><input type="checkbox" name="confirm" value="1" /> Send to the {count} lead{count === 1 ? "" : "s"} shown (those with an email)</label>
      <button disabled={pending || count === 0}>Send email</button>
      <Msg s={s} />
    </form>
  );
}

export function PartnerNotifyToggle({ partnerId, notify }: { partnerId: string; notify: boolean }) {
  const [s, action, pending] = useForm(togglePartnerNotifyAction);
  return (
    <form action={action}>
      <input type="hidden" name="partnerId" value={partnerId} />
      <input type="hidden" name="notify" value={notify ? "0" : "1"} />
      {notify ? "Emails the owner" : "No email to the owner"} <button disabled={pending} className="linklike">{notify ? "Turn off" : "Turn on"}</button>
      {s.error && <span className="form-error"> {s.error}</span>}
    </form>
  );
}

export function ImportLeadsForm({ partners }: { partners: Opt[] }) {
  const [s, action, pending] = useForm(importLeadsAction);
  return (
    <form action={action} className="inline-form">
      <label>From
        <select name="partnerId" defaultValue="">
          <option value="">Use each row&apos;s &quot;Referred by&quot; (referrers become affiliates)</option>
          {partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label>CSV file<input name="file" type="file" accept=".csv,text/csv" required /></label>
      <button disabled={pending}>{pending ? "Importing…" : "Import leads"}</button>
      {s.error && <p className="form-error">{s.error}</p>}
      {s.ok && s.message && <p className="form-ok" style={{ whiteSpace: "pre-wrap" }}>{s.message}</p>}
    </form>
  );
}
