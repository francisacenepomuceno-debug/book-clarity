"use server";

import { revalidatePath } from "next/cache";
import { resendFailedNotice } from "@/notify/resend";

export type ResendNoticeResult = { ok?: boolean; error?: string; sentTo?: string };

export async function resendNoticeAction(_: ResendNoticeResult, f: FormData): Promise<ResendNoticeResult> {
  const r = await resendFailedNotice(String(f.get("id") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/messages");
  return { ok: true, sentTo: r.sentTo };
}
