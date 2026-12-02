"use server";

import { revalidatePath } from "next/cache";
import { pauseClient, resumePausedClient } from "@/billing/pause";

export type PauseState = { error?: string; ok?: boolean };

export async function pauseClientAction(_: PauseState, f: FormData): Promise<PauseState> {
  const r = await pauseClient(String(f.get("clientId") ?? ""), String(f.get("note") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/clients/[subscriptionId]", "page");
  revalidatePath("/commissions");
  return { ok: true };
}

export async function resumePausedClientAction(_: PauseState, f: FormData): Promise<PauseState> {
  const r = await resumePausedClient(String(f.get("clientId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/clients/[subscriptionId]", "page");
  revalidatePath("/commissions");
  return { ok: true };
}
