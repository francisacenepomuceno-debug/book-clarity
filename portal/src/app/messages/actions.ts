"use server";

import { revalidatePath } from "next/cache";
import { resendFailedNotice, resendNoticesBulk } from "@/notify/resend";

export type ResendNoticeResult = { ok?: boolean; error?: string; sentTo?: string };

export async function resendNoticeAction(_: ResendNoticeResult, f: FormData): Promise<ResendNoticeResult> {
  const r = await resendFailedNotice(String(f.get("id") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/messages");
  return { ok: true, sentTo: r.sentTo };
}

export type ResendBulkResult = { done?: boolean; error?: string; message?: string };

export async function resendBulkAction(_: ResendBulkResult, f: FormData): Promise<ResendBulkResult> {
  const ids = String(f.get("ids") ?? "").split(",").filter(Boolean);
  const r = await resendNoticesBulk(ids);
  revalidatePath("/messages");
  const message = `Sent ${r.sent}${r.failed ? `, ${r.failed} not sent` : ""}${r.left ? `, ${r.left} more left: press again` : ""}.`;
  return r.sent === 0 && r.error ? { error: r.error } : { done: true, message: r.error ? `${message} ${r.error}` : message };
}
