"use client";

import { useActionState } from "react";
import { addNoteAction, deleteNoteAction, type NoteFormState } from "./notes-actions";

export function AddNoteForm({ clientId }: { clientId: string }) {
  const [s, action, pending] = useActionState<NoteFormState, FormData>(addNoteAction, {});
  return (
    <form action={action} className="stack-form" key={s.ok ? "sent" : "new"}>
      <input type="hidden" name="clientId" value={clientId} />
      <label>
        Add a note
        <textarea name="body" rows={5} required maxLength={4000} placeholder="Write anything the team should remember about this client: agreed pricing, promises, dates…" />
      </label>
      <button disabled={pending}>Save note</button>
      {s.ok && <p className="form-ok">Saved.</p>}
      {s.error && <p className="form-error">{s.error}</p>}
    </form>
  );
}

export function DeleteNoteButton({ noteId }: { noteId: string }) {
  const [s, action, pending] = useActionState<NoteFormState, FormData>(deleteNoteAction, {});
  return (
    <form action={action} onSubmit={(e) => { if (!window.confirm("Remove this note?")) e.preventDefault(); }} style={{ display: "inline" }}>
      <input type="hidden" name="noteId" value={noteId} />
      <button className="secondary" disabled={pending}>Remove</button>
      {s.error && <span className="form-error"> {s.error}</span>}
    </form>
  );
}
