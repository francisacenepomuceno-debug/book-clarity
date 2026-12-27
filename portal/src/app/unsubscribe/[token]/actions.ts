"use server";

import { unsubscribeLead } from "@/leads/unsubscribe";

export type UnsubResult = { result?: "done" | "already" | "invalid" };

export async function unsubscribeAction(_: UnsubResult, f: FormData): Promise<UnsubResult> {
  return { result: await unsubscribeLead(String(f.get("token") ?? "")) };
}
