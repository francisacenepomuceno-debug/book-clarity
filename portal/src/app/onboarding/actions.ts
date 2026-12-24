"use server";

import { revalidatePath } from "next/cache";
import { resendIntakeToOffice } from "@/onboarding/steps";
import { addToPipeline, completeStepManually } from "@/onboarding/manual";
import { addClientFromStripe } from "@/onboarding/fromStripe";
import { confirmCallHeld, markCallNoShow, recordCallHeldAfterTheFact } from "@/onboarding/callOutcome";
import { resolveQuickbooks, sendQuickbooksInviteToClient } from "@/onboarding/quickbooks";
import { removeUnpaidOnboarding } from "@/onboarding/remove";
import { assignOnboardingOwner } from "@/onboarding/owner";
import { resendOnboardingLink, startOnboarding, waiveOnboardingFee } from "@/onboarding/start";

export type StartFormResult = { ok?: boolean; error?: string; url?: string };
const str = (v: FormDataEntryValue | null) => String(v ?? "").trim();
const centsOrNull = (v: FormDataEntryValue | null) => (str(v) ? Math.round(Number(str(v).replace(/[$,]/g, "")) * 100) : null);

export async function startOnboardingAction(_: StartFormResult, f: FormData): Promise<StartFormResult> {
  const r = await startOnboarding({
    name: str(f.get("name")),
    companyName: str(f.get("companyName")) || null,
    email: str(f.get("email")),
    phone: str(f.get("phone")) || null,
    type: f.get("type") === "ACE" ? "ACE" : "DIRECT",
    packageId: str(f.get("packageId")) || null,
    customMonthlyCents: centsOrNull(f.get("customMonthly")),
    onboardingFeeCents: centsOrNull(f.get("onboardingFee")),
    aceSlot: f.get("type") === "ACE" && str(f.get("batchId")) ? { batchId: str(f.get("batchId")), startOn: str(f.get("startOn")) } : null,
  });
  if (!r.ok) return { error: r.error };
  revalidatePath("/onboarding");
  return { ok: true, url: r.url };
}

export async function waiveFeeAction(_: StartFormResult, f: FormData): Promise<StartFormResult> {
  const r = await waiveOnboardingFee(String(f.get("onboardingId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/onboarding");
  return { ok: true };
}

export async function resendLinkAction(_: StartFormResult, f: FormData): Promise<StartFormResult & { sentTo?: string }> {
  const r = await resendOnboardingLink(String(f.get("onboardingId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/onboarding");
  return { ok: true, sentTo: r.sentTo };
}

export async function sendIntakeToOfficeAction(_: StartFormResult, f: FormData): Promise<StartFormResult & { sentTo?: string }> {
  const r = await resendIntakeToOffice(String(f.get("onboardingId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/onboarding");
  return { ok: true, sentTo: r.sentTo };
}

export async function addToPipelineAction(_: StartFormResult, f: FormData): Promise<StartFormResult> {
  const r = await addToPipeline(String(f.get("clientId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/onboarding");
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function markStepDoneAction(_: StartFormResult, f: FormData): Promise<StartFormResult> {
  const r = await completeStepManually(String(f.get("onboardingId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/onboarding");
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function addFromStripeAction(_: StartFormResult & { name?: string }, f: FormData): Promise<StartFormResult & { name?: string }> {
  const r = await addClientFromStripe(String(f.get("customerId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/onboarding");
  revalidatePath("/", "layout");
  return { ok: true, name: r.name };
}

const done = async (r: { ok: boolean; error?: string }): Promise<StartFormResult> => {
  if (!r.ok) return { error: r.error };
  revalidatePath("/onboarding");
  revalidatePath("/", "layout");
  return { ok: true };
};

export async function callHeldAction(_: StartFormResult, f: FormData): Promise<StartFormResult> {
  return done(await confirmCallHeld(String(f.get("onboardingId") ?? "")));
}

export async function callHeldLateAction(_: StartFormResult, f: FormData): Promise<StartFormResult> {
  return done(await recordCallHeldAfterTheFact(String(f.get("onboardingId") ?? "")));
}

export async function callNoShowAction(_: StartFormResult, f: FormData): Promise<StartFormResult> {
  return done(await markCallNoShow(String(f.get("onboardingId") ?? "")));
}

export async function quickbooksAcceptedAction(_: StartFormResult, f: FormData): Promise<StartFormResult> {
  return done(await resolveQuickbooks(String(f.get("onboardingId") ?? ""), "ACCEPTED"));
}

export async function quickbooksSkippedAction(_: StartFormResult, f: FormData): Promise<StartFormResult> {
  return done(await resolveQuickbooks(String(f.get("onboardingId") ?? ""), "SKIPPED"));
}

export async function sendQuickbooksInviteAction(_: StartFormResult & { sentTo?: string }, f: FormData): Promise<StartFormResult & { sentTo?: string }> {
  const r = await sendQuickbooksInviteToClient(String(f.get("clientId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/onboarding");
  return { ok: true, sentTo: r.sentTo };
}

export async function removeOnboardingAction(_: StartFormResult, f: FormData): Promise<StartFormResult> {
  const r = await removeUnpaidOnboarding(String(f.get("onboardingId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/onboarding");
  return { ok: true };
}

export async function assignOwnerAction(_: StartFormResult, f: FormData): Promise<StartFormResult> {
  const r = await assignOnboardingOwner(str(f.get("onboardingId")), str(f.get("userId")) || null);
  if (!r.ok) return { error: r.error };
  revalidatePath("/onboarding");
  return { ok: true };
}
