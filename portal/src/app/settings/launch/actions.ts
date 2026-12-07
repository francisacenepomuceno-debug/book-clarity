"use server";

import { revalidatePath } from "next/cache";
import { fileReceiptsToDrive, loadInvoiceHistory, matchMissingPackages, type PackageMatchRow, setCardFee, setManualCheck, setNoticesOn, type CheckKey } from "@/settings/launch";

export type LaunchResult = { ok?: boolean; error?: string };
const done = (r: { ok: boolean; error?: string }): LaunchResult => {
  revalidatePath("/settings/launch");
  return r.ok ? { ok: true } : { error: r.error };
};

export async function checkAction(_: LaunchResult, f: FormData): Promise<LaunchResult> {
  return done(await setManualCheck(String(f.get("key")) as CheckKey, f.get("done") === "1"));
}
export async function noticesAction(_: LaunchResult, f: FormData): Promise<LaunchResult> {
  return done(await setNoticesOn(f.get("on") === "1"));
}
export async function cardFeeAction(_: LaunchResult, f: FormData): Promise<LaunchResult> {
  return done(
    await setCardFee({
      ratePercent: Number(f.get("rate")),
      excludedStates: String(f.get("states") ?? "").split(/[\s,]+/).filter(Boolean),
    }),
  );
}

export type HistoryResult = { ok?: boolean; error?: string; summary?: string };
export async function historyAction(_: HistoryResult, f: FormData): Promise<HistoryResult> {
  const r = await loadInvoiceHistory(String(f.get("since") ?? ""));
  revalidatePath("/settings/launch");
  return r.ok ? { ok: true, summary: r.summary } : { error: r.error };
}

export type PackageMatchResult = { error?: string; rows?: PackageMatchRow[]; applied?: number; mode?: "check" | "apply" };
export async function packageMatchAction(_: PackageMatchResult, f: FormData): Promise<PackageMatchResult> {
  const mode = f.get("intent") === "apply" ? "apply" : "check";
  const r = await matchMissingPackages(mode);
  revalidatePath("/settings/launch");
  return r.ok ? { rows: r.rows, applied: r.applied, mode } : { error: r.error };
}

export async function receiptsAction(_: HistoryResult): Promise<HistoryResult> {
  const r = await fileReceiptsToDrive();
  revalidatePath("/settings/launch");
  return r.ok ? { ok: true, summary: r.summary } : { error: r.error };
}
