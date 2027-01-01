"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/auth/permissions";
import { setCheck, startOffboarding, updateDetails, withdrawOffboarding } from "@/offboarding/offboarding";

export type FormResult = { ok?: boolean; error?: string; message?: string };
const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const done = (r: { ok: true } | { ok: false; error: string }): FormResult => {
  if (!r.ok) return { error: r.error };
  revalidatePath("/offboarding");
  return { ok: true };
};

export async function startOffboardingAction(_: FormResult, f: FormData): Promise<FormResult> {
  const me = await requirePermission("onboarding.manage");
  return done(await startOffboarding({ clientId: s(f, "clientId"), requestedOn: s(f, "requestedOn"), refund: s(f, "refund"), refundNote: s(f, "refundNote"), lastServiceDate: s(f, "lastServiceDate"), lastCloseMonth: s(f, "lastCloseMonth"), ownerUserId: s(f, "ownerUserId") }, me.id));
}

export async function setCheckAction(_: FormResult, f: FormData): Promise<FormResult> {
  const me = await requirePermission("onboarding.manage");
  return done(await setCheck(s(f, "offboardingId"), s(f, "item"), s(f, "on") === "1", me.id));
}

export async function updateDetailsAction(_: FormResult, f: FormData): Promise<FormResult> {
  const me = await requirePermission("onboarding.manage");
  return done(await updateDetails(s(f, "offboardingId"), { lastServiceDate: s(f, "lastServiceDate"), lastCloseMonth: s(f, "lastCloseMonth"), ownerUserId: s(f, "ownerUserId"), notes: s(f, "notes") }, me.id));
}

export async function withdrawAction(_: FormResult, f: FormData): Promise<FormResult> {
  const me = await requirePermission("clients.cancel");
  const r = await withdrawOffboarding(s(f, "offboardingId"), me.id);
  const out = done(r);
  if (r.ok && r.ended > 0) out.message = "Called off. Packages that were cancelled immediately can't be taken back here: restart them from the client page.";
  return out;
}
