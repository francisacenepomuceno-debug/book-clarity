"use server";

import { revalidatePath } from "next/cache";
import { countersignContinuation } from "@/ace/agreement";

export type CsResult = { error?: string };

export async function countersignContinuationAction(_: CsResult, f: FormData): Promise<CsResult> {
  const id = String(f.get("agreementId") ?? "");
  const mode = String(f.get("sigMode") ?? "draw");
  const r = await countersignContinuation(id, new Date(), mode === "type" ? null : String(f.get("signatureImage") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath(`/contracts/continuation/${id}`);
  revalidatePath("/contracts");
  revalidatePath("/ace");
  return {};
}
