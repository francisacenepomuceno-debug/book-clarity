"use client";

import { useActionState, useState } from "react";
import { restartClientAction, type RestartState } from "./restart-actions";

type Option = { id: string; name: string; monthlyCents: number };

export function RestartForm({ clientId, options, today, defaultPackageId }: { clientId: string; options: Option[]; today: string; defaultPackageId: string }) {
  const [s, action, pending] = useActionState<RestartState, FormData>(restartClientAction, {});
  const first = options.find((o) => o.id === defaultPackageId) ?? options[0];
  const [monthly, setMonthly] = useState((first.monthlyCents / 100).toFixed(2));
  return (
    <form
      action={action}
      className="inline-form"
      onSubmit={(e) => {
        const f = new FormData(e.currentTarget);
        if (!window.confirm(`Start a new subscription at $${f.get("monthly")}/month? The client's saved payment method is charged automatically on ${f.get("firstChargeOn")}.`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="clientId" value={clientId} />
      <label>
        Package
        <select
          name="packageId"
          defaultValue={first.id}
          onChange={(e) => {
            const o = options.find((x) => x.id === e.target.value);
            if (o) setMonthly((o.monthlyCents / 100).toFixed(2));
          }}
        >
          {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </label>
      <label>
        Monthly price ($)
        <input name="monthly" inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value)} required />
      </label>
      <label>
        First charge date
        <input name="firstChargeOn" type="date" min={today} defaultValue={today} required />
      </label>
      <button disabled={pending}>{pending ? "Starting…" : "Restart subscription"}</button>
      {s.error && <p className="form-error">{s.error}</p>}
      {s.ok && s.message && <p className="muted">{s.message}</p>}
    </form>
  );
}
