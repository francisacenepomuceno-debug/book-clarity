import { db } from "@/lib/db";
import { ROLE_LABEL } from "@/users/roles";
import { requireSignedIn } from "@/users/account";
import { PortalHeader } from "@/app/PortalHeader";
import { signOutEverywhereAction } from "@/users/actions";
import { DetailsForm, PasswordForm } from "./AccountForms";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const me = await requireSignedIn();
  const u = await db.user.findUniqueOrThrow({ where: { id: me.id }, select: { totpSecret: true, totpEnabled: true, phone: true } });
  return (
    <>
      <PortalHeader role={me.role} viewerName={me.name} />
      <main>
        <p><a href="/">← All clients</a></p>
        <h2>My account</h2>
        <p className="muted">Signed in as {me.email} · {ROLE_LABEL[me.role]}</p>
        <section className="panel pad">
          <h3>My details</h3>
          <DetailsForm name={me.name} email={me.email} phone={u.phone ?? ""} canText />
        </section>
        <section className="panel pad">
          <h3>Password</h3>
          <PasswordForm />
        </section>
        <section className="panel pad">
          <h3>Sign out everywhere</h3>
          <p className="muted">Ends every sign-in on every phone and computer, including this one. Use it if a device was lost or shared. Changing your password also signs out your other devices.</p>
          <form action={signOutEverywhereAction}><button className="secondary">Sign out everywhere</button></form>
        </section>
        <section className="panel pad">
          <h3>Authenticator app</h3>
          {!u.totpSecret ? (
            <p className="muted">Not set up. You sign in with a code sent to your email{u.phone ? " or phone" : ""}. To use an authenticator app instead, ask the Super Admin to show your setup key.</p>
          ) : u.totpEnabled ? (
            <p className="muted">In use. Its key can&apos;t be shown again. If you lose your phone or need a new setup, ask the Super Admin to press &ldquo;New password&rdquo; next to your name.</p>
          ) : (
            <p className="muted">Not used yet. If you can&apos;t find your setup key and QR code, ask the Super Admin to show them again. If your mobile number is saved above, you can also get a text code at sign-in.</p>
          )}
        </section>
      </main>
    </>
  );
}
