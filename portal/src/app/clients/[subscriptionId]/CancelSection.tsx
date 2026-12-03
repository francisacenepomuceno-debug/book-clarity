import type { Role } from "@prisma/client";
import { can } from "@/auth/permissions";
import { CANCEL_REASONS } from "@/billing/cancel";
import { subscriptionsOf } from "@/clients/subscriptions";
import { db } from "@/lib/db";
import { fmtDate } from "@/lib/format";
import { CancelForm, KeepButton } from "./CancelForms";

/** Super Admin and Owners: cancel one package or all of them, at the end of the paid period or immediately. */
export async function CancelSection({ clientId, role }: { clientId: string; role: Role }) {
  if (!can(role, "clients.cancel")) return null;
  const c = await db.client.findUnique({ where: { id: clientId } });
  if (!c || (c.endedAt && c.endedAt <= new Date())) return null;
  const live = (await subscriptionsOf(c)).filter((s) => !s.endedAt);
  if (!live.length) return null;
  const rows = await db.clientSubscription.findMany({ where: { stripeSubscriptionId: { in: live.map((s) => s.subscriptionId) } } });
  const info = new Map(rows.map((r) => [r.stripeSubscriptionId, r]));
  const scheduled = live.filter((s) => info.get(s.subscriptionId)?.cancelAt);
  const open = live.filter((s) => !info.get(s.subscriptionId)?.cancelAt);
  const name = (s: (typeof live)[number]) => s.productName ?? "Subscription";
  const options = [...open.map((s) => ({ value: s.subscriptionId, label: name(s) })), ...(open.length > 1 ? [{ value: "all", label: "All packages" }] : [])];
  return (
    <section className="panel pad">
      <h3>Cancel subscription</h3>
      {scheduled.map((s) => {
        const r = info.get(s.subscriptionId)!;
        return (
          <div key={s.subscriptionId}>
            <p>
              <strong>{name(s)}</strong> cancels on {fmtDate(r.cancelAt!)}
              {r.cancelReason ? `: ${r.cancelReason}` : ""}. They keep service until then.
            </p>
            <KeepButton clientId={clientId} subscriptionId={s.subscriptionId} />
          </div>
        );
      })}
      {options.length > 0 ? (
        <>
          <p className="muted">Ends billing in Stripe. By default the client keeps service until the end of the period they have paid for; no refund is given.</p>
          <CancelForm clientId={clientId} options={options} reasons={[...CANCEL_REASONS]} />
        </>
      ) : null}
    </section>
  );
}
