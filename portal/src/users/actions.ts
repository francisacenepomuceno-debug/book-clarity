"use server";

import type { Role } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { db } from "@/lib/db";
import { redirect } from "next/navigation";
import { changeOwnPassword, changeUserRole, setUserPhone, showAuthenticatorSetup, signOutEverywhere, signOutUser, updateOwnDetails } from "@/users/account";
import { resendInvite } from "@/users/invite";
import { bootstrapSuperAdmin, provisionUser, type Provisioned } from "@/users/provision";

export type CreateUserState = { error?: string; created?: Provisioned };

export async function createUserAction(_: CreateUserState, form: FormData): Promise<CreateUserState> {
  let actor;
  try {
    actor = await requirePermission("users.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { error: "You don't have permission to do that." };
    throw e;
  }
  try {
    const created = await provisionUser(
      { email: String(form.get("email") ?? ""), name: String(form.get("name") ?? ""), role: String(form.get("role") ?? "") as Role, phone: String(form.get("phone") ?? "") },
      { actorId: actor.id },
    );
    revalidatePath("/settings/users");
    return { created };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function setupAction(_: CreateUserState, form: FormData): Promise<CreateUserState> {
  const r = await bootstrapSuperAdmin(String(form.get("token") ?? ""), {
    email: String(form.get("email") ?? ""),
    name: String(form.get("name") ?? ""),
  });
  if (!r.ok) return { error: r.error };
  const { ok: _ok, ...created } = r;
  return { created };
}

/**
 * Super Admin: gives an existing user a new temporary password (and a new authenticator key, for Owners and Super
 * Admins) when they never received their sign-in details or are locked out. Shown once, like a new user's.
 * Not for your own account: that would sign you out of the only account that can fix it.
 */
export async function resetUserAction(_: CreateUserState, form: FormData): Promise<CreateUserState> {
  let actor;
  try {
    actor = await requirePermission("users.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { error: "You don't have permission to do that." };
    throw e;
  }
  const id = String(form.get("userId") ?? "");
  if (id === actor.id) return { error: "You can't reset your own sign-in here." };
  const u = await db.user.findUnique({ where: { id } });
  if (!u) return { error: "User not found." };
  try {
    const created = await provisionUser({ email: u.email, name: u.name, role: u.role }, { reset: true, actorId: actor.id });
    revalidatePath("/settings/users");
    return { created };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export type InviteState = CreateUserState & { emailed?: "sent" | "not_sent" };

/** Super Admin: resets the user's temporary password and emails them their sign-in details again. */
export async function resendInviteAction(_: InviteState, form: FormData): Promise<InviteState> {
  const r = await resendInvite(String(form.get("userId") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/settings/users");
  return { created: r.created, emailed: r.email === "SENT" ? "sent" : "not_sent" };
}

export type AccountState = { ok?: boolean; error?: string };
const f = (form: FormData, k: string) => String(form.get(k) ?? "");

export async function updateAccountAction(_: AccountState, form: FormData): Promise<AccountState> {
  const r = await updateOwnDetails({ name: f(form, "name"), email: f(form, "email"), phone: f(form, "phone"), currentPassword: f(form, "currentPassword") });
  if (!r.ok) return { error: r.error };
  revalidatePath("/account");
  return { ok: true };
}

export async function changePasswordAction(_: AccountState, form: FormData): Promise<AccountState> {
  const r = await changeOwnPassword({ currentPassword: f(form, "currentPassword"), newPassword: f(form, "newPassword"), confirm: f(form, "confirm") });
  return r.ok ? { ok: true } : { error: r.error };
}

export type SetupState = { error?: string; setup?: { email: string; name: string; totpSecret: string; otpauthUrl: string } };

export async function showSetupAction(_: SetupState, form: FormData): Promise<SetupState> {
  const r = await showAuthenticatorSetup(f(form, "userId"));
  if (!r.ok) return { error: r.error };
  const { ok: _ok, ...setup } = r;
  return { setup };
}

export async function setPhoneAction(_: AccountState, form: FormData): Promise<AccountState> {
  const r = await setUserPhone(f(form, "userId"), f(form, "phone"));
  if (!r.ok) return { error: r.error };
  revalidatePath("/settings/users");
  return { ok: true };
}

export async function changeRoleAction(_: AccountState, form: FormData): Promise<AccountState> {
  const r = await changeUserRole(f(form, "userId"), f(form, "role") as Role);
  if (!r.ok) return { error: r.error };
  revalidatePath("/settings/users");
  return { ok: true };
}

/** My account → Sign out everywhere: ends every session including this one, then shows the sign-in page. */
export async function signOutEverywhereAction(): Promise<void> {
  await signOutEverywhere();
  redirect("/login");
}

export async function signOutUserAction(_: AccountState, form: FormData): Promise<AccountState> {
  const r = await signOutUser(f(form, "userId"));
  return r.ok ? { ok: true } : { error: r.error };
}
