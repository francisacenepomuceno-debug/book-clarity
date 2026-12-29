"use server";

import { sendBiweeklyReport } from "@/reports/biweeklySend";

export type SendResult = { ok?: boolean; error?: string; to?: string };

export async function sendBiweeklyAction(): Promise<SendResult> {
  const r = await sendBiweeklyReport();
  return r.ok ? { ok: true, to: r.to } : { error: r.error };
}
