"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { signContinuation } from "@/ace/agreement";
import { startSetupFromToken } from "@/ace/continuation";

export type AgreementState = { error?: string };
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

async function toPaymentSetup(token: string): Promise<AgreementState> {
  const h = await headers();
  const base = process.env.PORTAL_BASE_URL ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const r = await startSetupFromToken(token, base);
  if ("error" in r) return { error: r.error };
  redirect(r.url);
}

/** The client signs the continuation agreement, then goes straight on to saving their payment method. */
export async function signContinuationAction(_: AgreementState, f: FormData): Promise<AgreementState> {
  const token = str(f, "token");
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "unknown";
  const r = await signContinuation(token, {
    agree: f.get("agree") === "on",
    signerName: str(f, "signerName"),
    signatureImage: str(f, "sigMode") === "type" ? null : str(f, "signatureImage"),
  }, ip);
  if (!r.ok) return { error: r.error };
  return toPaymentSetup(token);
}

/** Already signed: carry on to the payment method. */
export async function continueToPaymentAction(_: AgreementState, f: FormData): Promise<AgreementState> {
  return toPaymentSetup(str(f, "token"));
}
