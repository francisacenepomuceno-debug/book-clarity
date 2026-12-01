"use client";

import { useActionState } from "react";
import { addExecutiveAction, mergeExecutiveAction, markPaidAction, setPayoutAction, countPaymentAction, setCommissionAction, setPackageMonthsAction, type FormResult } from "./actions";

export function AddExecutiveForm() {
  const [s, action, pending] = useActionState<FormResult, FormData>(addExecutiveAction, {});
  return (
    <form action={action} className="inline-form">
      <label>Name<input name="name" required placeholder="e.g. Jose" /></label>
      <button disabled={pending}>Add executive</button>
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

export function CommissionForm(p: {
  subscriptionId: string;
  executives: { id: string; name: string }[];
  current: { executiveId: string; ratePercent: number }[];
  monthsBeforePortal: number;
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
      <label>
        Paid months earned before the portal
        <input name="monthsBeforePortal" type="number" min="0" max="12" step="1" defaultValue={p.monthsBeforePortal} />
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
