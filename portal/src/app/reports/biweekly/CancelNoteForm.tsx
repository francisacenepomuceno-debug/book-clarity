"use client";

import { useActionState } from "react";
import { saveCancelNoteAction, type NoteResult } from "./actions";

/** Edit what a cancelled row really is: the day the client asked, the kind, and a note. */
export function CancelNoteForm({ subscriptionId, requestedOn, kind, note, kinds }: { subscriptionId: string; requestedOn: string; kind: string; note: string; kinds: { value: string; label: string }[] }) {
  const [s, action, pending] = useActionState<NoteResult, FormData>(saveCancelNoteAction, {});
  return (
    <details>
      <summary>Edit</summary>
      <form action={action} className="stack">
        <input type="hidden" name="subscriptionId" value={subscriptionId} />
        <label>Date the client asked<input type="date" name="requestedOn" defaultValue={requestedOn} /></label>
        <label>What it is
          <select name="kind" defaultValue={kind}>{kinds.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</select>
        </label>
        <label>Note<textarea name="note" maxLength={300} rows={3} defaultValue={note} /></label>
        <button disabled={pending}>{pending ? "Saving..." : "Save"}</button>
        {s.ok && <span className="form-ok"> Saved.</span>}
        {s.error && <p className="form-error">{s.error}</p>}
      </form>
    </details>
  );
}
