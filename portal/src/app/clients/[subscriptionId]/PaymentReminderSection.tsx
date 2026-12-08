import type { Role } from "@prisma/client";
import { can } from "@/auth/permissions";
import { db } from "@/lib/db";
import { remindable } from "@/notify/payments";
import { ResendReminderButton } from "./ResendReminderButton";

/** Owners can resend the unpaid-invoice reminder by hand while a monthly invoice is open. */
export async function PaymentReminderSection({ clientId, role, subscriptionId, openInStripe }: { clientId: string; role: Role; subscriptionId?: string; /** This subscription has an unpaid invoice in Stripe (read live by the page). */ openInStripe?: boolean }) {
  if (!can(role, "ace.manage")) return null;
  const c = await db.client.findUnique({ where: { id: clientId } });
  if (!c || !remindable(c, new Date())) return null;
  const open = await db.invoice.count({ where: { clientId, kind: "SUBSCRIPTION", status: "open" } });
  if (!open && !openInStripe) return null;
  return (
    <section className="panel pad">
      <h3>Unpaid invoice</h3>
      <p className="muted">Emails and texts the client the pay-with-a-new-method link now. It always sends, even if an earlier reminder was skipped.</p>
      <ResendReminderButton clientId={clientId} subscriptionId={subscriptionId} />
    </section>
  );
}
