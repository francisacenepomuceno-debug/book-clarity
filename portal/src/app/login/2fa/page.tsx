import { redirect } from "next/navigation";
import { getCurrentSession } from "@/auth/current";
import { db } from "@/lib/db";
import { TotpForm } from "./TotpForm";

export const dynamic = "force-dynamic";

export default async function TwoFactorPage() {
  const s = await getCurrentSession();
  if (!s) redirect("/login");
  if (s.twoFactorVerified) redirect("/");
  const user = await db.user.findUniqueOrThrow({ where: { id: s.user.id }, select: { totpSecret: true, totpEnabled: true, phone: true } });

  return (
    <main className="auth">
      <div className="card">
        <h1>Two-step sign-in</h1>
        <p>
          {user.totpSecret
            ? "Enter the 6-digit code from your authenticator app, or have a code emailed"
            : "Have a code emailed"}
          {user.phone ? " or texted to your phone." : " to you."}
        </p>
        {user.totpSecret && !user.totpEnabled && user.phone && <p className="muted">First time? Any of these works. Your authenticator key and QR code come from the Super Admin.</p>}
        <TotpForm canText={Boolean(user.phone)} hasApp={Boolean(user.totpSecret)} />
      </div>
    </main>
  );
}
