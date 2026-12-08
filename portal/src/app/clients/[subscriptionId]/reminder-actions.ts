"use server";

import { revalidatePath } from "next/cache";
import { resendPaymentReminder } from "@/notify/payments";

export type ReminderResult = { ok?: boolean; error?: string; sentTo?: string };

export async function resendReminderAction(_: ReminderResult, f: FormData): Promise<ReminderResult> {
  const r = await resendPaymentReminder(String(f.get("clientId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/messages");
  return { ok: true, sentTo: r.sentTo };
}
