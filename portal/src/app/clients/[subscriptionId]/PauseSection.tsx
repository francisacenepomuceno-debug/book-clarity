import type { Role } from "@prisma/client";
import { can } from "@/auth/permissions";
import { db } from "@/lib/db";
import { fmtDate } from "@/lib/format";
import { PauseForm, UnpauseButton } from "./PauseForms";

/** Super Admin and Owners: pause a client's billing by hand, and resume it later. */
export async function PauseSection({ clientId, role }: { clientId: string; role: Role }) {
  if (!can(role, "clients.pause")) return null;
  const c = await db.client.findUnique({ where: { id: clientId }, select: { pausedAt: true, pausedNote: true, suspendedAt: true, endedAt: true, stripeSubscriptionId: true } });
  if (!c || (c.endedAt && c.endedAt <= new Date()) || c.suspendedAt || !c.stripeSubscriptionId) return null;
  return (
    <section className="panel pad">
      {c.pausedAt ? (
        <>
          <h3 className="s-PAUSED">Paused since {fmtDate(c.pausedAt)}</h3>
          <p>
            Billing is paused in Stripe{c.pausedNote ? ` (${c.pausedNote})` : ""}. No bills go out, no payment reminders are sent, and no commission is expected. Resume when they are ready to be billed again;
            commission starts again by itself.
          </p>
          <UnpauseButton clientId={clientId} />
        </>
      ) : (
        <>
          <h3>Pause billing</h3>
          <p className="muted">For a client who has asked to stop for now. Stripe stops billing every package they pay for until you resume them. Bills that would have gone out meanwhile are voided, with no late fees.</p>
          <PauseForm clientId={clientId} />
        </>
      )}
    </section>
  );
}
