"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/auth/permissions";
import { requestCancellation } from "@/offboarding/request";
import { withdrawOffboarding } from "@/offboarding/offboarding";
import { keepSubscription, type CancelWhen } from "@/billing/cancel";

export type CancelState = { error?: string; ok?: boolean; message?: string };

function refresh() {
  revalidatePath("/clients/[subscriptionId]", "page");
  revalidatePath("/commissions");
  revalidatePath("/offboarding");
  revalidatePath("/reports/biweekly");
}

/** "Client asked to cancel": cancels in Stripe, records the request and refund choice, opens the offboarding, alerts the team. */
export async function cancelClientAction(_: CancelState, f: FormData): Promise<CancelState> {
  const when: CancelWhen = f.get("when") === "now" ? "now" : "period_end";
  const r = await requestCancellation({
    clientId: String(f.get("clientId") ?? ""),
    subscriptionId: String(f.get("subscriptionId") ?? ""),
    requestedOn: String(f.get("requestedOn") ?? ""),
    refund: String(f.get("refund") ?? ""),
    when,
    reason: String(f.get("reason") ?? ""),
    note: String(f.get("note") ?? ""),
  });
  if (!r.ok) return { error: r.error };
  refresh();
  const bills = r.unpaidBills ? ` ${r.unpaidBills} unpaid bill${r.unpaidBills === 1 ? "" : "s"} stay open${when === "now" ? ": void them in Stripe if they should not be collected" : " and are still collected"}.` : "";
  const started = r.offboarding ? " The offboarding is open at step 1." : " They still have another package, so no offboarding was opened.";
  const alert = r.notified ? ` ${r.notified} team member${r.notified === 1 ? "" : "s"} emailed.` : "";
  return { ok: true, message: `${when === "now" ? "Cancelled now." : "Scheduled to cancel at the end of the current period."}${bills}${started}${alert}` };
}

/** Takes back a scheduled cancellation that was made the old way (no offboarding behind it). */
export async function keepSubscriptionAction(_: CancelState, f: FormData): Promise<CancelState> {
  const r = await keepSubscription(String(f.get("clientId") ?? ""), String(f.get("subscriptionId") ?? ""));
  if (!r.ok) return { error: r.error };
  refresh();
  return { ok: true };
}

/** "Client is staying", from the client page: calls the offboarding off and takes back the scheduled cancellation. */
export async function clientStayingAction(_: CancelState, f: FormData): Promise<CancelState> {
  const me = await requirePermission("clients.cancel");
  const r = await withdrawOffboarding(String(f.get("offboardingId") ?? ""), me.id);
  if (!r.ok) return { error: r.error };
  refresh();
  return { ok: true, message: r.ended > 0 ? "Called off. Packages that were cancelled immediately can't be taken back here: restart them below." : "Called off. The scheduled cancellation was taken back." };
}
