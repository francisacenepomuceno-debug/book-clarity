"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/auth/permissions";
import { saveCancelNote } from "@/billing/cancelNote";
import { sendBiweeklyReport } from "@/reports/biweeklySend";

export type SendResult = { ok?: boolean; error?: string; to?: string };

export async function sendBiweeklyAction(): Promise<SendResult> {
  const r = await sendBiweeklyReport();
  return r.ok ? { ok: true, to: r.to } : { error: r.error };
}

export type NoteResult = { ok?: boolean; error?: string };

/** Super Admin and Owners: record the real request date, what the row is, and a note for a cancelled row. */
export async function saveCancelNoteAction(_: NoteResult, f: FormData): Promise<NoteResult> {
  const actor = await requirePermission("clients.cancel");
  const r = await saveCancelNote(
    { subscriptionId: String(f.get("subscriptionId") ?? ""), requestedOn: String(f.get("requestedOn") ?? ""), kind: String(f.get("kind") ?? ""), note: String(f.get("note") ?? "") },
    actor.id,
  );
  if (!r.ok) return { error: r.error };
  revalidatePath("/reports/biweekly");
  return { ok: true };
}
