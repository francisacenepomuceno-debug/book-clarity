"use server";

import { revalidatePath } from "next/cache";
import { cancelClient, keepSubscription, type CancelWhen } from "@/billing/cancel";

export type CancelState = { error?: string; ok?: boolean; message?: string };

function refresh() {
  revalidatePath("/clients/[subscriptionId]", "page");
  revalidatePath("/commissions");
}

export async function cancelClientAction(_: CancelState, f: FormData): Promise<CancelState> {
  const when: CancelWhen = f.get("when") === "now" ? "now" : "period_end";
  const r = await cancelClient({
    clientId: String(f.get("clientId") ?? ""),
    subscriptionId: String(f.get("subscriptionId") ?? ""),
    when,
    reason: String(f.get("reason") ?? ""),
    note: String(f.get("note") ?? ""),
  });
  if (!r.ok) return { error: r.error };
  refresh();
  const bills = r.unpaidBills ? ` ${r.unpaidBills} unpaid bill${r.unpaidBills === 1 ? "" : "s"} stay open. Void them in Stripe if they should not be collected.` : "";
  return { ok: true, message: when === "now" ? `Cancelled now.${bills}` : "Scheduled to cancel at the end of the paid period." };
}

export async function keepSubscriptionAction(_: CancelState, f: FormData): Promise<CancelState> {
  const r = await keepSubscription(String(f.get("clientId") ?? ""), String(f.get("subscriptionId") ?? ""));
  if (!r.ok) return { error: r.error };
  refresh();
  return { ok: true };
}
