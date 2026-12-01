import type { Role } from "@prisma/client";
import { can } from "@/auth/permissions";
import { listClientNotes } from "@/clients/notes";
import { fmtDate } from "@/lib/format";
import { AddNoteForm, DeleteNoteButton } from "./NoteForms";

/** Free-text notes about a client (agreed pricing, promises…). Shown to people who can see client money. */
export async function NotesSection({ clientId, role }: { clientId: string; role: Role }) {
  if (!can(role, "clients.viewFinancials")) return null;
  const notes = await listClientNotes(clientId);
  const canWrite = can(role, "ace.manage");
  if (notes.length === 0 && !canWrite) return null;
  return (
    <section className="panel pad" id="notes" style={{ marginTop: 16 }}>
      <h3>Notes</h3>
      {notes.length === 0 ? (
        <p className="muted">No notes yet.</p>
      ) : (
        <ul className="plain notes-list">
          {notes.map((n) => (
            <li key={n.id}>
              <div className="muted">{n.authorName} · {fmtDate(n.createdAt)}</div>
              <div style={{ whiteSpace: "pre-wrap" }}>{n.body}</div>
              {canWrite && <DeleteNoteButton noteId={n.id} />}
            </li>
          ))}
        </ul>
      )}
      {canWrite && <AddNoteForm clientId={clientId} />}
    </section>
  );
}
