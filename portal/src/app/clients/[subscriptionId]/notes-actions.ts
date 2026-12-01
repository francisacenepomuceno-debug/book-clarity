"use server";

import { revalidatePath } from "next/cache";
import { addClientNote, deleteClientNote } from "@/clients/notes";

export type NoteFormState = { ok?: boolean; error?: string };

export async function addNoteAction(_: NoteFormState, f: FormData): Promise<NoteFormState> {
  const r = await addClientNote(String(f.get("clientId") ?? ""), String(f.get("body") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/clients/[subscriptionId]", "page");
  return { ok: true };
}

export async function deleteNoteAction(_: NoteFormState, f: FormData): Promise<NoteFormState> {
  const r = await deleteClientNote(String(f.get("noteId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/clients/[subscriptionId]", "page");
  return { ok: true };
}
