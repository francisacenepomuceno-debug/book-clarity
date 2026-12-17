"use server";

import { revalidatePath } from "next/cache";
import { restartClient } from "@/billing/restart";
import { fmtDate } from "@/lib/format";
import { formatUsd } from "@/lib/money";

export type RestartState = { error?: string; ok?: boolean; message?: string };

export async function restartClientAction(_: RestartState, f: FormData): Promise<RestartState> {
  const dollars = Number(String(f.get("monthly") ?? "").replace(/[$,\s]/g, ""));
  const r = await restartClient({
    clientId: String(f.get("clientId") ?? ""),
    packageId: String(f.get("packageId") ?? ""),
    monthlyCents: Math.round(dollars * 100),
    firstChargeOn: String(f.get("firstChargeOn") ?? ""),
  });
  if (!r.ok) return { error: r.error };
  revalidatePath("/clients/[subscriptionId]", "page");
  revalidatePath("/");
  return { ok: true, message: `Started. ${formatUsd(r.monthlyCents)}/month, first charge ${fmtDate(new Date(`${r.firstChargeOn}T12:00:00`))}.` };
}
