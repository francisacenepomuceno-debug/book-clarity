import { db } from "@/lib/db";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import type { ActionResult } from "@/billing/discounts";

const MAX = 4000;

/** Notes about a client, newest first. Anyone who can see client money can read them. */
export async function listClientNotes(clientId: string) {
  await requirePermission("clients.viewFinancials");
  return db.clientNote.findMany({ where: { clientId }, orderBy: { createdAt: "desc" } });
}

/** Owners and the Super Admin: add a note to a client. */
export async function addClientNote(clientId: string, body: string): Promise<ActionResult> {
  let actor;
  try {
    actor = await requirePermission("ace.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "Only Owners and the Super Admin can add notes." };
    throw e;
  }
  const text = body.replace(/\r\n/g, "\n").trim();
  if (!text) return { ok: false, error: "Write the note first." };
  if (text.length > MAX) return { ok: false, error: `Keep the note under ${MAX} characters.` };
  if (!(await db.client.findUnique({ where: { id: clientId }, select: { id: true } }))) return { ok: false, error: "Client not found. Refresh and try again." };
  const n = await db.clientNote.create({ data: { clientId, authorId: actor.id, authorName: actor.name, body: text } });
  await writeAudit({ actorId: actor.id, action: "client_note_added", entity: "Client", entityId: clientId, after: { noteId: n.id } });
  return { ok: true };
}

/** Owners and the Super Admin: remove a note. */
export async function deleteClientNote(noteId: string): Promise<ActionResult> {
  let actor;
  try {
    actor = await requirePermission("ace.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "Only Owners and the Super Admin can remove notes." };
    throw e;
  }
  const n = await db.clientNote.findUnique({ where: { id: noteId } });
  if (!n) return { ok: false, error: "That note no longer exists." };
  await db.clientNote.delete({ where: { id: noteId } });
  await writeAudit({ actorId: actor.id, action: "client_note_removed", entity: "Client", entityId: n.clientId, before: { body: n.body, authorName: n.authorName } });
  return { ok: true };
}
