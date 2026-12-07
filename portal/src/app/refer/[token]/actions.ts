"use server";

import { submitReferral } from "@/leads/partners";

export type ReferResult = { ok?: boolean; error?: string };

export async function referAction(_: ReferResult, f: FormData): Promise<ReferResult> {
  // Hidden field only a bot fills in: pretend it worked.
  if (String(f.get("website_url") ?? "").trim()) return { ok: true };
  const s = (k: string) => String(f.get(k) ?? "").trim();
  const r = await submitReferral(s("token"), { contactName: s("contactName"), companyName: s("companyName"), email: s("email"), phone: s("phone"), note: s("note") });
  return r.ok ? { ok: true } : { error: r.error };
}
