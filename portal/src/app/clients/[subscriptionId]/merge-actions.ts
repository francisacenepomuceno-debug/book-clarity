"use server";

import { revalidatePath } from "next/cache";
import { mergeClients } from "@/clients/merge";

export type MergeState = { ok?: boolean; error?: string; message?: string };

export async function mergeClientsAction(_: MergeState, f: FormData): Promise<MergeState> {
  const r = await mergeClients(String(f.get("clientId") ?? ""), String(f.get("duplicateId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/", "layout");
  return { ok: true, message: `${r.invoices} invoice${r.invoices === 1 ? "" : "s"} and ${r.subscriptions} subscription${r.subscriptions === 1 ? "" : "s"} moved` };
}
