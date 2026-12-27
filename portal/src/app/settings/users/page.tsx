import { headers } from "next/headers";
import { requirePermission } from "@/auth/permissions";
import { db } from "@/lib/db";
import { fmtDate } from "@/lib/format";
import { PortalHeader } from "@/app/PortalHeader";
import { NewUserForm } from "./NewUserForm";
import { ResetUserButton } from "./ResetUserButton";
import { SignOutUserButton } from "./SignOutUserButton";
import { ResendInviteButton } from "./ResendInviteButton";
import { PhoneForm } from "./PhoneForm";
import { ChangeRoleForm } from "./ChangeRoleForm";
import { ROLE_LABEL } from "@/users/roles";
import { requiresTwoFactor } from "@/auth/permissions";
import { ShowSetupButton } from "./ShowSetupButton";

export const dynamic = "force-dynamic";

export default async function UsersPage() {
  const viewer = await requirePermission("users.manage");
  const users = await db.user.findMany({ orderBy: [{ role: "asc" }, { name: "asc" }] });
  const h = await headers();
  const loginUrl = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}/login`;
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/">← All clients</a></p>
        <h2>Users</h2>
        <section className="panel pad">
          <h3>Add a user</h3>
          <p className="muted">A temporary password (and, for Owners and Super Admins, an authenticator key) is shown once. New users are not emailed automatically: share the details privately. If someone never got theirs, press "Resend invite" next to their name to email them a fresh sign-in, or "New password" to just show one here.</p>
          <NewUserForm loginUrl={loginUrl} />
        </section>
        <section className="panel">
          <table>
            <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Authenticator</th><th>Mobile (text codes)</th><th>Added</th><th></th></tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}</td>
                  <td>{u.email}</td>
                  <td>{u.id === viewer.id ? ROLE_LABEL[u.role] : <ChangeRoleForm userId={u.id} name={u.name} role={u.role} />}</td>
                  <td>{!requiresTwoFactor(u.role) ? "not needed" : u.totpEnabled ? "in use" : "not used yet"}</td>
                  <td>{!requiresTwoFactor(u.role) ? "not needed" : <PhoneForm userId={u.id} phone={u.phone ?? ""} />}</td>
                  <td>{fmtDate(u.createdAt)}</td>
                  <td>{u.id !== viewer.id && <ResendInviteButton userId={u.id} name={u.name} loginUrl={loginUrl} />}{u.id !== viewer.id && <SignOutUserButton userId={u.id} name={u.name} />}{u.id !== viewer.id && <ResetUserButton userId={u.id} name={u.name} loginUrl={loginUrl} />}{requiresTwoFactor(u.role) && !u.totpEnabled && u.id !== viewer.id && <ShowSetupButton userId={u.id} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </main>
    </>
  );
}
