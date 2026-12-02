"use server";

import { revalidatePath } from "next/cache";
import { renameClient, separateCompany } from "@/clients/companies";
import { updateClientDetails } from "@/clients/details";

export type CompanyFormState = { ok?: boolean; error?: string };

export async function separateCompanyAction(_: CompanyFormState, f: FormData): Promise<CompanyFormState> {
  const sub = String(f.get("subscriptionId") ?? "");
  const r = await separateCompany(sub, String(f.get("name") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath(`/clients/${sub}`);
  revalidatePath("/");
  return { ok: true };
}

export async function renameClientAction(_: CompanyFormState, f: FormData): Promise<CompanyFormState> {
  const r = await renameClient(String(f.get("clientId") ?? ""), String(f.get("name") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath(`/clients/${String(f.get("subscriptionId") ?? "")}`);
  revalidatePath("/");
  return { ok: true };
}

export type DetailsFormState = { ok?: boolean; error?: string; emailChanged?: boolean };

export async function updateDetailsAction(_: DetailsFormState, f: FormData): Promise<DetailsFormState> {
  const r = await updateClientDetails(String(f.get("clientId") ?? ""), {
    name: String(f.get("name") ?? ""),
    email: String(f.get("email") ?? ""),
    phone: String(f.get("phone") ?? ""),
    companyName: String(f.get("companyName") ?? ""),
  });
  if (!r.ok) return { error: r.error };
  revalidatePath(`/clients/${String(f.get("subscriptionId") ?? "")}`);
  revalidatePath("/onboarding");
  revalidatePath("/");
  return { ok: true, emailChanged: r.emailChanged };
}
