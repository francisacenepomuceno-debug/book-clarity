"use client";

import { useActionState } from "react";
import { addExecutiveAction, mergeExecutiveAction, markPaidAction, undoPaidAction, setPayoutAction, setW9Action, setKindAction, countPaymentAction, addLineAction, removeLineAction, moveLineAction, assignAceAction, setCommissionAction, setPackageMonthsAction, setPackageTermsAction, type FormResult } from "./actions";

export function AddExecutiveForm({ kind = "PARTNER" }: { kind?: "PARTNER" | "AFFILIATE" }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(addExecutiveAction, {});
  return (
    <form action={action} className="inline-form">
      <input type="hidden" name="kind" value={kind} />
      <label>Name<input name="name" required placeholder={kind === "AFFILIATE" ? "e.g. Joe Harrell" : "e.g. Jose"} /></label>
      <button disabled={pending}>{kind === "AFFILIATE" ? "Add affiliate" : "Add executive"}</button>
      {s.error && <p className="form-error">{s.error}</p>}
    </form>
  );
}

export function CountPaymentForm({ invoiceId, pageKey }: { invoiceId: string; pageKey: string }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(countPaymentAction, {});
  if (s.ok) return <span className="form-ok"> Counted.</span>;
  return (
    <form action={action} className="row-form" style={{ display: "inline-flex", marginLeft: 8 }}>
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <input type="hidden" name="pageKey" value={pageKey} />
      <button disabled={pending}>Count it for commission</button>
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}

export function AddLineForm({ executives, clients, today }: { executives: { id: string; name: string }[]; clients: string[]; today: string }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(addLineAction, {});
  return (
    <form action={action} className="stack-form">
      <div className="inline-form">
        <label>
          Executive
          <select name="executiveId" required defaultValue="">
            <option value="" disabled>Choose…</option>
            {executives.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
        </label>
        <label className="grow">
          Client
          <input name="client" list="commission-clients" required placeholder="Start typing the client's name" />
          <datalist id="commission-clients">{clients.map((c) => <option key={c} value={c} />)}</datalist>
        </label>
        <label>Date<input type="date" name="date" defaultValue={today} required /></label>
      </div>
      <div className="inline-form">
        <label>Client paid ($)<input name="amount" type="number" step="0.01" min="0.01" required placeholder="950.00" /></label>
        <label>Rate (%)<input name="rate" type="number" step="0.01" min="0.01" max="100" required defaultValue="10" /></label>
        <label className="grow">Note<input name="note" required maxLength={200} placeholder="e.g. Aug prepayment, paid outside Stripe" /></label>
        <button disabled={pending}>Add line</button>
      </div>
      {s.ok && <p className="form-ok">Added. It shows on that month&apos;s statement.</p>}
      {s.error && <p className="form-error">{s.error}</p>}
    </form>
  );
}

export function AssignAceForm({ executives, count, defaultDate }: { executives: { id: string; name: string }[]; count: number; defaultDate: string }) {
  const [s, action, pending] = useActionState<FormResult & { note?: string }, FormData>(assignAceAction, {});
  if (s.ok) return <p className="form-ok">{s.note} Refresh to see the list.</p>;
  return (
    <form action={action} className="inline-form" onSubmit={(e) => { if (!window.confirm(`Put ${count} ACE client${count === 1 ? "" : "s"} under this executive?`)) e.preventDefault(); }}>
      <label>
        Put all {count} ACE clients under
        <select name="executiveId" required defaultValue="">
          <option value="" disabled>Choose…</option>
          {executives.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
      </label>
      <label>Rate %<input name="rate" type="number" step="0.01" min="0.01" max="100" defaultValue="10" required /></label>
      <label>Effective from<input type="date" name="effectiveFrom" defaultValue={defaultDate} required /></label>
      <button disabled={pending}>Assign</button>
      {s.error && <p className="form-error">{s.error}</p>}
    </form>
  );
}

export function MoveLineForm({ entryId, month }: { entryId: string; month: string }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(moveLineAction, {});
  if (s.ok) return <span className="form-ok"> Moved. Refresh to see it.</span>;
  return (
    <form action={action} className="row-form" onSubmit={(e) => { if (!window.confirm("Move this line to that month's statement?")) e.preventDefault(); }}>
      <input type="hidden" name="entryId" value={entryId} />
      <input type="month" name="month" defaultValue={month} required aria-label="Move to month" />
      <button className="secondary" disabled={pending}>Move</button>
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}

export function RemoveLineForm({ entryId }: { entryId: string }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(removeLineAction, {});
  if (s.ok) return <span className="form-ok"> Removed.</span>;
  return (
    <form action={action} className="row-form" onSubmit={(e) => { if (!window.confirm("Remove this line?")) e.preventDefault(); }}>
      <input type="hidden" name="entryId" value={entryId} />
      <button className="secondary" disabled={pending}>Remove</button>
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}

export function PayoutForm({ executiveId, method, details, methods }: { executiveId: string; method: string; details: string; methods: readonly string[] }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(setPayoutAction, {});
  return (
    <form action={action} className="row-form">
      <input type="hidden" name="executiveId" value={executiveId} />
      <select name="method" defaultValue={method} aria-label="How paid">
        <option value="">How they're paid…</option>
        {methods.map((m) => <option key={m} value={m}>{m}</option>)}
      </select>
      <input name="details" defaultValue={details} placeholder="Note, e.g. Zelle email" aria-label="Payout note" maxLength={200} />
      <button disabled={pending}>Save</button>
      {s.ok && <span className="form-ok">Saved.</span>}
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}

export function AffiliateForm({ executiveId, kind, w9Status }: { executiveId: string; kind: "PARTNER" | "AFFILIATE"; w9Status: "NOT_REQUESTED" | "REQUESTED" | "RECEIVED" }) {
  const [k, kindAction, kindPending] = useActionState<FormResult, FormData>(setKindAction, {});
  const [w, w9Action, w9Pending] = useActionState<FormResult, FormData>(setW9Action, {});
  return (
    <>
      <form action={kindAction} className="row-form">
        <input type="hidden" name="executiveId" value={executiveId} />
        <select name="kind" defaultValue={kind} aria-label="Type">
          <option value="PARTNER">Partner</option>
          <option value="AFFILIATE">Affiliate (10% · 12 months · direct clients)</option>
        </select>
        <button disabled={kindPending}>Save type</button>
        {k.error && <span className="form-error">{k.error}</span>}
      </form>
      {kind === "AFFILIATE" && (
        <form action={w9Action} className="row-form">
          <input type="hidden" name="executiveId" value={executiveId} />
          <select name="status" defaultValue={w9Status} aria-label="W-9">
            <option value="NOT_REQUESTED">W-9: not requested</option>
            <option value="REQUESTED">W-9: requested</option>
            <option value="RECEIVED">W-9: received</option>
          </select>
          <button disabled={w9Pending}>Save W-9</button>
          {w.ok && <span className="form-ok">Saved.</span>}
          {w.error && <span className="form-error">{w.error}</span>}
        </form>
      )}
    </>
  );
}

export function MarkPaidForm({ executiveId, month, today, method, methods }: { executiveId: string; month: string; today: string; method: string; methods: readonly string[] }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(markPaidAction, {});
  return (
    <form action={action} className="row-form">
      <input type="hidden" name="executiveId" value={executiveId} />
      <input type="hidden" name="month" value={month} />
      <input type="date" name="paidOn" defaultValue={today} required aria-label="Paid on" />
      <select name="method" defaultValue={method} aria-label="Paid by">
        <option value="">Paid by…</option>
        {methods.map((m) => <option key={m} value={m}>{m}</option>)}
      </select>
      <input name="reference" placeholder="Transaction # (optional)" aria-label="Transaction number" />
      <button disabled={pending}>Mark paid</button>
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}

/** Undo "Mark paid" after a mis-click: the month returns to unpaid. */
export function UndoPaidForm({ executiveId, month, label }: { executiveId: string; month: string; label: string }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(undoPaidAction, {});
  return (
    <form
      action={action}
      className="row-form"
      onSubmit={(e) => {
        if (!window.confirm(`Undo "Mark paid" for ${label}? It goes back to unpaid so you can mark it paid again.`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="executiveId" value={executiveId} />
      <input type="hidden" name="month" value={month} />
      <button className="secondary" disabled={pending}>{pending ? "Undoing…" : "Undo paid"}</button>
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}

export function CommissionForm(p: {
  subscriptionId: string;
  executives: { id: string; name: string }[];
  current: { executiveId: string; ratePercent: number }[];
  today: string;
}) {
  const [s, action, pending] = useActionState<FormResult, FormData>(setCommissionAction, {});
  const row = (i: 1 | 2) => (
    <>
      <label>
        Executive {i}
        <select name={`exec${i}`} defaultValue={p.current[i - 1]?.executiveId ?? ""} required={i === 1}>
          <option value="">{i === 1 ? "Choose…" : "— none —"}</option>
          {p.executives.map((e) => (
            <option key={e.id} value={e.id}>{e.name}</option>
          ))}
        </select>
      </label>
      <label>
        Rate %
        <input name={`rate${i}`} type="number" step="0.01" min="0" max="30" defaultValue={p.current[i - 1]?.ratePercent ?? (i === 1 ? 10 : "")} />
      </label>
    </>
  );
  return (
    <form action={action} className="inline-form">
      <input type="hidden" name="subscriptionId" value={p.subscriptionId} />
      {row(1)}
      {row(2)}
      <label>
        Effective from
        <input name="effectiveFrom" type="date" defaultValue={p.today} required />
      </label>
      <button disabled={pending}>{pending ? "Saving…" : "Save commission"}</button>
      {s.error && <p className="form-error">{s.error}</p>}
      {s.ok && <p className="form-ok">Saved. Any commission now due has been added.</p>}
    </form>
  );
}

/** Paid months of an additional package that already earned commission before the portal. */
export function PackageMonthsForm(p: { subscriptionId: string; pageKey: string; months: number }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(setPackageMonthsAction, {});
  return (
    <form action={action} className="row-form">
      <input type="hidden" name="packageSubscriptionId" value={p.subscriptionId} />
      <input type="hidden" name="pageKey" value={p.pageKey} />
      <label className="muted">Months earned before the portal <input type="number" name="months" min={0} max={12} step={1} defaultValue={p.months} style={{ width: 70 }} /></label>
      <button className="secondary" disabled={pending}>Save</button>
      {s.ok && <span className="form-ok">Saved.</span>}
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}

/** Owners: merge a duplicate executive (e.g. one the import created) into another. */
export function MergeExecutiveForm(p: { from: { id: string; name: string }; others: { id: string; name: string }[] }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(mergeExecutiveAction, {});
  if (p.others.length === 0) return null;
  return (
    <form
      action={action}
      className="row-form"
      onSubmit={(e) => {
        const into = (e.currentTarget.elements.namedItem("intoId") as HTMLSelectElement).selectedOptions[0]?.text;
        if (!window.confirm(`Merge "${p.from.name}" into "${into}"? Their commission splits, lines and statements move to ${into}, and "${p.from.name}" is removed.`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="fromId" value={p.from.id} />
      <select name="intoId" aria-label={`Merge ${p.from.name} into`} defaultValue="">
        <option value="" disabled>Merge into…</option>
        {p.others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
      <button className="secondary" disabled={pending}>Merge</button>
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}

/** One package's commission terms: how many paid months earn commission, and how many were already earned before the portal. */
export function PackageTermsForm(p: { subscriptionId: string; pageKey: string; windowMonths: number; monthsBefore: number; windowIsDefault: boolean }) {
  const [s, action, pending] = useActionState<FormResult, FormData>(setPackageTermsAction, {});
  return (
    <form action={action} className="inline-form">
      <input type="hidden" name="packageSubscriptionId" value={p.subscriptionId} />
      <input type="hidden" name="pageKey" value={p.pageKey} />
      <label>
        Months that earn commission
        <input name="windowMonths" type="number" min={1} max={12} step={1} defaultValue={p.windowIsDefault ? "" : p.windowMonths} placeholder={String(p.windowMonths)} />
      </label>
      <label>
        Already earned before the portal
        <input name="monthsBefore" type="number" min={0} max={12} step={1} defaultValue={p.monthsBefore} />
      </label>
      <button className="secondary" disabled={pending}>{pending ? "Saving…" : "Save"}</button>
      {s.ok && <span className="form-ok">Saved.</span>}
      {s.error && <span className="form-error">{s.error}</span>}
    </form>
  );
}
