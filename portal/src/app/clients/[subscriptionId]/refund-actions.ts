"use server";

import { revalidatePath } from "next/cache";
import { refundInvoice } from "@/billing/refundInvoice";
import { formatUsd } from "@/lib/money";

export type RefundState = { error?: string; ok?: boolean; message?: string };

export async function refundInvoiceAction(_: RefundState, f: FormData): Promise<RefundState> {
  const r = await refundInvoice(String(f.get("invoiceId") ?? ""), { keepFee: f.get("keepFee") === "1" });
  if (!r.ok) return { error: r.error };
  revalidatePath("/clients/[subscriptionId]", "page");
  revalidatePath("/commissions");
  revalidatePath("/reports");
  return { ok: true, message: `Refunded ${formatUsd(r.amountCents)}. The client's bank usually shows it in 5 to 10 days.` };
}
