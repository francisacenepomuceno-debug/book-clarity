"use server";

import { subscriptionRef } from "@/clients/subscriptions";
import { revalidatePath } from "next/cache";
import { addCommissionLine, assignOwnerToAceClients, moveCommissionLine, removeCommissionLine, addExecutive, countPaymentForCommission, setExecutivePayout, setExecutiveW9, setExecutiveKind, mergeExecutive, setClientCommission, setPackageMonthsBeforePortal, setPackageCommissionTerms } from "@/commissions/splits";
import { markStatementPaid, reopenStatement } from "@/commissions/statements";
import { startOfDayIn } from "@/domain/commission";
import { db } from "@/lib/db";
import { searchClients } from "@/clients/search";

export type FormResult = { ok?: boolean; error?: string };
const tz = () => process.env.BUSINESS_TZ ?? "America/New_York";

export async function addExecutiveAction(_: FormResult, form: FormData): Promise<FormResult> {
  const r = await addExecutive(String(form.get("name") ?? ""), form.get("kind") === "AFFILIATE" ? "AFFILIATE" : "PARTNER");
  if (!r.ok) return { error: r.error };
  revalidatePath("/commissions");
  return { ok: true };
}

export async function markPaidAction(_: FormResult, form: FormData): Promise<FormResult> {
  const paidOn = String(form.get("paidOn") ?? "");
  const r = await markStatementPaid(String(form.get("executiveId") ?? ""), String(form.get("month") ?? ""), startOfDayIn(paidOn, tz()), {
    method: String(form.get("method") ?? ""),
    reference: String(form.get("reference") ?? ""),
  });
  if (!r.ok) return { error: r.error };
  revalidatePath("/commissions");
  return { ok: true };
}

export async function undoPaidAction(_: FormResult, form: FormData): Promise<FormResult> {
  const executiveId = String(form.get("executiveId") ?? "");
  const month = String(form.get("month") ?? "");
  const r = await reopenStatement(executiveId, month);
  if (!r.ok) return { error: r.error };
  revalidatePath("/commissions");
  revalidatePath(`/commissions/${executiveId}/${month}`);
  return { ok: true };
}

export async function countPaymentAction(_: FormResult, form: FormData): Promise<FormResult> {
  const r = await countPaymentForCommission(String(form.get("invoiceId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath(`/clients/${String(form.get("pageKey") ?? "")}`);
  revalidatePath("/commissions");
  return { ok: true };
}

export async function addLineAction(_: FormResult, form: FormData): Promise<FormResult> {
  const query = String(form.get("client") ?? "").trim();
  if (!query) return { error: "Choose the client." };
  const found = await searchClients(query, 5);
  const exact = found.filter((c) => (c.companyName || c.name).toLowerCase() === query.toLowerCase() || `${c.companyName} (${c.name})`.toLowerCase() === query.toLowerCase());
  const matches = exact.length === 1 ? exact : found;
  if (matches.length !== 1) return { error: matches.length === 0 ? "No client matches that. Pick one from the suggestions." : "More than one client matches. Pick one from the suggestions." };
  const r = await addCommissionLine({
    executiveId: String(form.get("executiveId") ?? ""),
    clientId: matches[0].id,
    date: String(form.get("date") ?? ""),
    baseCents: Math.round(Number(form.get("amount")) * 100),
    ratePercent: Number(form.get("rate")),
    note: String(form.get("note") ?? ""),
  });
  if (!r.ok) return { error: r.error };
  revalidatePath("/commissions");
  return { ok: true };
}

export async function assignAceAction(_: FormResult & { note?: string }, form: FormData): Promise<FormResult & { note?: string }> {
  const r = await assignOwnerToAceClients({
    executiveId: String(form.get("executiveId") ?? ""),
    ratePercent: Number(form.get("rate")),
    effectiveFrom: startOfDayIn(String(form.get("effectiveFrom") ?? ""), tz()),
  });
  if (!r.ok) return { error: r.error };
  revalidatePath("/commissions");
  return { ok: true, note: `${r.assigned} ACE client${r.assigned === 1 ? "" : "s"} assigned.` };
}

export async function moveLineAction(_: FormResult, form: FormData): Promise<FormResult> {
  const r = await moveCommissionLine(String(form.get("entryId") ?? ""), String(form.get("month") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/commissions");
  return { ok: true };
}

export async function removeLineAction(_: FormResult, form: FormData): Promise<FormResult> {
  const r = await removeCommissionLine(String(form.get("entryId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/commissions");
  return { ok: true };
}

export async function setPayoutAction(_: FormResult, form: FormData): Promise<FormResult> {
  const r = await setExecutivePayout(String(form.get("executiveId") ?? ""), String(form.get("method") ?? ""), String(form.get("details") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/commissions");
  return { ok: true };
}

export async function setCommissionAction(_: FormResult, form: FormData): Promise<FormResult> {
  const subscriptionId = String(form.get("subscriptionId") ?? "");
  // The form key is the Stripe subscription id, or the portal client id for clients without one (ACE).
  const client = subscriptionId.startsWith("sub_")
    ? ((await subscriptionRef(subscriptionId))?.client ?? null)
    : await db.client.findUnique({ where: { id: subscriptionId }, select: { id: true } });
  if (!client) return { error: "Client not found. Refresh and try again." };
  const shares = [1, 2]
    .map((i) => ({ executiveId: String(form.get(`exec${i}`) ?? ""), ratePercent: Number(form.get(`rate${i}`)) }))
    .filter((s) => s.executiveId);
  const months = String(form.get("monthsBeforePortal") ?? "").trim();
  const windowRaw = form.has("windowMonths") ? String(form.get("windowMonths") ?? "").trim() : null;
  const r = await setClientCommission(client.id, {
    shares,
    effectiveFrom: startOfDayIn(String(form.get("effectiveFrom") ?? ""), tz()),
    monthsBeforePortal: months === "" ? undefined : Number(months),
    windowMonths: windowRaw === null ? undefined : windowRaw === "" ? null : Number(windowRaw),
  });
  if (!r.ok) return { error: r.error };
  revalidatePath(`/clients/${subscriptionId}`);
  revalidatePath("/commissions");
  return { ok: true };
}

export async function setPackageMonthsAction(_: FormResult, form: FormData): Promise<FormResult> {
  const sub = String(form.get("packageSubscriptionId") ?? "");
  const r = await setPackageMonthsBeforePortal(sub, Number(form.get("months")));
  if (!r.ok) return { error: r.error };
  revalidatePath(`/clients/${String(form.get("pageKey") ?? sub)}`);
  return { ok: true };
}

export async function mergeExecutiveAction(_: FormResult, form: FormData): Promise<FormResult> {
  const r = await mergeExecutive(String(form.get("fromId") ?? ""), String(form.get("intoId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/commissions");
  return { ok: true };
}

export async function setW9Action(_: FormResult, form: FormData): Promise<FormResult> {
  const status = String(form.get("status") ?? "") as "NOT_REQUESTED" | "REQUESTED" | "RECEIVED";
  const r = await setExecutiveW9(String(form.get("executiveId") ?? ""), status);
  if (!r.ok) return { error: r.error };
  revalidatePath("/commissions");
  return { ok: true };
}

export async function setKindAction(_: FormResult, form: FormData): Promise<FormResult> {
  const kind = form.get("kind") === "AFFILIATE" ? "AFFILIATE" : "PARTNER";
  const r = await setExecutiveKind(String(form.get("executiveId") ?? ""), kind);
  if (!r.ok) return { error: r.error };
  revalidatePath("/commissions");
  return { ok: true };
}

export async function setPackageTermsAction(_: FormResult, form: FormData): Promise<FormResult> {
  const sub = String(form.get("packageSubscriptionId") ?? "");
  const windowRaw = String(form.get("windowMonths") ?? "").trim();
  const r = await setPackageCommissionTerms(sub, { windowMonths: windowRaw === "" ? null : Number(windowRaw), monthsBefore: Number(form.get("monthsBefore") ?? 0) });
  if (!r.ok) return { error: r.error };
  revalidatePath(`/clients/${String(form.get("pageKey") ?? sub)}`);
  revalidatePath("/commissions");
  return { ok: true };
}
