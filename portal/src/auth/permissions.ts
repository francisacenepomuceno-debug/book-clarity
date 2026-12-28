import { redirect } from "next/navigation";
import type { Role } from "@prisma/client";

export const ALL_PERMISSIONS = [
  "clients.view",
  "clients.viewFinancials",
  "payments.view",
  "payments.viewAmounts",
  "onboarding.view",
  "onboarding.manage",
  /** Confirms the onboarding call took place (or was a no-show) and accepts the client's QuickBooks invite. */
  "onboarding.confirm",
  "reviews.view",
  "leads.view",
  "leads.add",
  "discounts.apply",
  "commissions.view",
  "commissions.markPaid",
  "ace.manage",
  "clients.pause",
  "clients.cancel",
  "reports.view",
  "audit.view",
  "settings.manage",
  "users.manage",
] as const;
export type Permission = (typeof ALL_PERMISSIONS)[number];

const ADMIN: Permission[] = ["clients.view", "payments.view", "onboarding.view", "onboarding.manage", "onboarding.confirm", "reviews.view"];
/** Read-only: looks at payment monitoring, commissions and the onboarding pipeline; changes nothing. */
const VIEWER: Permission[] = ["clients.view", "payments.view", "payments.viewAmounts", "onboarding.view", "commissions.view", "leads.view"];
const OWNER: Permission[] = ALL_PERMISSIONS.filter((p) => p !== "settings.manage" && p !== "users.manage");

const GRANTS: Record<Role, ReadonlySet<Permission>> = {
  ADMIN: new Set(ADMIN),
  VIEWER: new Set(VIEWER),
  OWNER: new Set(OWNER),
  SUPER_ADMIN: new Set(ALL_PERMISSIONS),
};

export function can(role: Role, p: Permission): boolean {
  return GRANTS[role].has(p);
}

export class ForbiddenError extends Error {
  status = 403;
  constructor(p: Permission) {
    super(`Forbidden: missing permission ${p}`);
  }
}

export type SessionUser = { id: string; email: string; name: string; role: Role; totpEnabled: boolean };
export type CurrentSession = { user: SessionUser; twoFactorVerified: boolean } | null;

/** Every role signs in with a second step (authenticator app, or a code texted or emailed to the person). */
export const requiresTwoFactor = (_role: Role) => true;

/** Owners and the Super Admin: the people who can countersign and who get staff alerts. (Not about 2FA.) */
export const isOwnerLevel = (role: Role) => role === "OWNER" || role === "SUPER_ADMIN";

/**
 * Server-side gate for every page and action. No session → /login.
 * Anyone without a verified 2FA step → /login/2fa. Missing permission → ForbiddenError (403).
 */
export async function requirePermission(
  p: Permission,
  getSession: () => Promise<CurrentSession> = defaultGetSession,
): Promise<SessionUser> {
  const s = await getSession();
  if (!s) redirect("/login");
  if (requiresTwoFactor(s.user.role) && !s.twoFactorVerified) redirect("/login/2fa");
  if (!can(s.user.role, p)) throw new ForbiddenError(p);
  return s.user;
}

async function defaultGetSession(): Promise<CurrentSession> {
  const { getCurrentSession } = await import("@/auth/current");
  return getCurrentSession();
}
