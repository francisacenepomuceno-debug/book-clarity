"use client";

import { useActionState } from "react";
import { cancelPriceIncreaseAction, schedulePriceIncreaseAction, setExistingClientsAction, type PriceChangeFormState } from "./price-actions";

export function PriceIncreaseForm(p: { packageId: string; packageName: string; currentPrice: string; earliest: string; suggested: string }) {
  const [s, action, pending] = useActionState<PriceChangeFormState, FormData>(schedulePriceIncreaseAction, {});
  return (
    <form
      action={action}
      className="inline-form"
      onSubmit={(e) => {
        const f = new FormData(e.currentTarget);
        const msg = `Raise ${p.packageName} from ${p.currentPrice} to $${f.get("newMonthly")}/month starting ${f.get("startsOn")}?\n\nNew clients pay the new price from that date. Current clients on the full price move at their first bill on or after it, and are emailed 30 days before. Clients with a discount or custom price are not changed.`;
        if (!window.confirm(msg)) e.preventDefault();
      }}
    >
      <input type="hidden" name="packageId" value={p.packageId} />
      <label>New monthly price ($)<input name="newMonthly" type="number" step="0.01" min="1" required /></label>
      <label>Starts on<input name="startsOn" type="date" min={p.earliest} defaultValue={p.suggested} required /></label>
      <button disabled={pending}>Schedule price increase</button>
      {s.error && <p className="form-error">{s.error}</p>}
      {s.ok && <p className="form-ok">Scheduled.</p>}
    </form>
  );
}

export function CancelPriceIncrease({ priceChangeId }: { priceChangeId: string }) {
  const [s, action, pending] = useActionState<PriceChangeFormState, FormData>(cancelPriceIncreaseAction, {});
  return (
    <form action={action} onSubmit={(e) => { if (!window.confirm("Cancel this price increase? No client has been moved yet.")) e.preventDefault(); }}>
      <input type="hidden" name="priceChangeId" value={priceChangeId} />
      <button className="secondary" disabled={pending}>Cancel price increase</button>
      {s.error && <p className="form-error">{s.error}</p>}
    </form>
  );
}

/** Whether a scheduled increase also emails and moves current clients. Off by default: only new clients get the new price. */
export function ExistingClientsSwitch({ on }: { on: boolean }) {
  const [s, action, pending] = useActionState<PriceChangeFormState, FormData>(setExistingClientsAction, {});
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!on && !window.confirm("Turn this on? Current clients on the full price will be emailed 30 days before their first new-price bill and moved to the new price.")) e.preventDefault();
      }}
    >
      <p>
        Price increases and current clients: <strong>{on ? "emailed and moved" : "held"}</strong>
        <span className="muted"> · {on ? "Current clients get the 30-day notice and move to the new price." : "Only new clients get the new price. No current client is emailed or moved."}</span>
      </p>
      <input type="hidden" name="on" value={on ? "0" : "1"} />
      <button className="secondary" disabled={pending}>{on ? "Hold current clients" : "Email and move current clients"}</button>
      {s.error && <p className="form-error">{s.error}</p>}
    </form>
  );
}
