import type { Role } from "@prisma/client";

export const ROLE_LABEL: Record<Role, string> = { SUPER_ADMIN: "Super Admin", OWNER: "Owner", ADMIN: "Admin", VIEWER: "Viewer" };

/** What each user type can do, for the Users page. */
export const ROLE_HELP: Record<Role, string> = {
  SUPER_ADMIN: "everything",
  OWNER: "everything except users and settings",
  ADMIN: "clients, payments, onboarding, reviews",
  VIEWER: "view only: payment monitoring, commissions and the onboarding pipeline",
};

/** Roles shown in pickers, most powerful first. */
export const ROLES: Role[] = ["SUPER_ADMIN", "OWNER", "ADMIN", "VIEWER"];
