"use client";

import { useActionState } from "react";
import { cardFeeAction, checkAction, historyAction, noticesAction, receiptsAction, packageMatchAction, type HistoryResult, type LaunchResult, type PackageMatchResult } from "./actions";

const Msg = ({ s }: { s: LaunchResult }) => (s.error ? <p className="form-error">{s.error}</p> : null);

export function CheckToggle(p: { k: string; done: boolean }) {
  const [s, action, pending] = useActionState<LaunchResult, FormData>(checkAction, {});
  return (
    <form action={action} style={{ display: "inline" }}>
      <input type="hidden" name="key" value={p.k} />
      <input type="hidden" name="done" value={p.done ? "0" : "1"} />
      <button className={p.done ? "secondary" : ""} disabled={pending}>{p.done ? "Undo" : "Mark done"}</button>
      <Msg s={s} />
    </form>
  );
}

export function NoticesSwitch(p: { on: boolean }) {
  const [s, action, pending] = useActionState<LaunchResult, FormData>(noticesAction, {});
  return (
    <form action={action}>
      <input type="hidden" name="on" value={p.on ? "0" : "1"} />
      <button className={p.on ? "secondary" : ""} disabled={pending}>{p.on ? "Turn client notices off" : "Turn client notices on"}</button>
      <Msg s={s} />
    </form>
  );
}

export function CardFeeForm(p: { ratePercent: number; states: string }) {
  const [s, action, pending] = useActionState<LaunchResult, FormData>(cardFeeAction, {});
  return (
    <form action={action} className="inline-form">
      <label>Rate (%)<input name="rate" type="number" step="0.01" min="0" max="3" defaultValue={p.ratePercent} /></label>
      <label>States with no fee<input name="states" defaultValue={p.states} placeholder="e.g. CT, MA" /></label>
      <button disabled={pending}>Save rate and states</button>
      <Msg s={s} />
      {s.ok && <p className="form-ok">Saved.</p>}
    </form>
  );
}

export function HistoryForm() {
  const [s, action, pending] = useActionState<HistoryResult, FormData>(historyAction, {});
  return (
    <form action={action} className="inline-form">
      <label>Copy invoices from<input name="since" type="date" defaultValue="2025-01-01" required /></label>
      <button disabled={pending}>{pending ? "Loading… (up to a few minutes)" : "Load invoice history"}</button>
      {s.error && <p className="form-error">{s.error}</p>}
      {s.ok && <p className="form-ok">{s.summary}</p>}
    </form>
  );
}

export function PackageMatchForm() {
  const [s, action, pending] = useActionState<PackageMatchResult, FormData>(packageMatchAction, {});
  return (
    <form action={action}>
      <p>
        <button name="intent" value="check" disabled={pending}>{pending ? "Checking…" : "Check which packages they had"}</button>{" "}
        <button name="intent" value="apply" className="secondary" disabled={pending} onClick={(e) => { if (!confirm("Set the package on every client listed below as \"will be set\"? Clients with no match are left alone.")) e.preventDefault(); }}>Set the matched packages</button>
      </p>
      {s.error && <p className="form-error">{s.error}</p>}
      {s.mode === "apply" && <p className="form-ok">{s.applied} client{s.applied === 1 ? "" : "s"} updated.</p>}
      {s.rows && (s.rows.length === 0 ? <p className="muted">Every client already has a package.</p> : (
        <table>
          <thead><tr><th>Client</th><th>Status</th><th>Stripe product</th><th>Package</th><th>Note</th></tr></thead>
          <tbody>
            {s.rows.map((r, i) => (
              <tr key={i}><td>{r.name}</td><td>{r.ended ? "Left" : "Active"}</td><td>{r.products || "-"}</td><td>{r.packageName ? (s.mode === "apply" ? r.packageName : `${r.packageName} (will be set)`) : "-"}</td><td>{r.note || ""}</td></tr>
            ))}
          </tbody>
        </table>
      ))}
    </form>
  );
}

export function ReceiptsForm() {
  const [s, action, pending] = useActionState<HistoryResult, FormData>(receiptsAction, {});
  return (
    <form action={action} className="inline-form">
      <button disabled={pending}>{pending ? "Filing… (up to a minute)" : "Create and file past receipts"}</button>
      {s.error && <p className="form-error">{s.error}</p>}
      {s.ok && <p className="form-ok">{s.summary}</p>}
    </form>
  );
}
