"use client";

import { useActionState } from "react";
import { mergeClientsAction, type MergeState } from "./merge-actions";

export function MergeForm({ clientId, options }: { clientId: string; options: { id: string; label: string; likely: boolean }[] }) {
  const [s, action, pending] = useActionState<MergeState, FormData>(mergeClientsAction, {});
  if (s.ok) return <p className="form-ok">Merged: {s.message}. Refresh the page to see the combined record.</p>;
  const likely = options.filter((o) => o.likely);
  const rest = options.filter((o) => !o.likely);
  return (
    <form
      action={action}
      className="inline-form"
      onSubmit={(e) => {
        const sel = (e.currentTarget.elements.namedItem("duplicateId") as HTMLSelectElement | null)?.selectedOptions[0]?.text ?? "";
        if (!window.confirm(`Merge "${sel}" into this client? The other record is removed and this can't be undone.`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="clientId" value={clientId} />
      <label className="grow">
        The duplicate to merge into this client
        <select name="duplicateId" required defaultValue="">
          <option value="" disabled>Choose a client…</option>
          {likely.length > 0 && <optgroup label="Likely duplicates">{likely.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</optgroup>}
          <optgroup label="All other clients">{rest.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</optgroup>
        </select>
      </label>
      <button disabled={pending}>{pending ? "Merging…" : "Merge into this client"}</button>
      {s.error && <p className="form-error">{s.error}</p>}
    </form>
  );
}
