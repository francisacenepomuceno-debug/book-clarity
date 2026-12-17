"use server";

import { revalidatePath } from "next/cache";
import { retryInvoice } from "@/billing/retryInvoice";
import { formatUsd } from "@/lib/money";

export type RetryState = { error?: string; ok?: boolean; message?: string };

export async function retryInvoiceAction(_: RetryState, f: FormData): Promise<RetryState> {
  const r = await retryInvoice(String(f.get("invoiceId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/clients/[subscriptionId]", "page");
  revalidatePath("/commissions");
  return {
    ok: true,
    message: r.outcome === "paid" ? `Paid ${formatUsd(r.amountCents)}.` : `${formatUsd(r.amountCents)} is processing. A bank payment takes a few days to clear and can still fail.`,
  };
}
