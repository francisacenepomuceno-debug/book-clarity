import type { Role } from "@prisma/client";
import { can } from "@/auth/permissions";
import { CANCEL_REASONS } from "@/billing/cancel";
import { subscriptionsOf } from "@/clients/subscriptions";
import { db } from "@/lib/db";
import { fmtDate } from "@/lib/format";
import { CancelForm, KeepButton, StayingButton } from "./CancelForms";
import { unpaidBills } from "@/offboarding/request";
import { stageLabel, currentStage, parseChecks } from "@/domain/offboarding";
import { formatUsd } from "@/lib/money";
import { todayInTz } from "@/lib/format";

/** Super Admin and Owners: "Client asked to cancel" (one package or all, at the end of the current period or immediately), which also opens the offboarding. */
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
  const off = await db.offboarding.findFirst({ where: { clientId, completedAt: null, withdrawnAt: null }, orderBy: { createdAt: "desc" } });
  const unpaid = open.length ? await unpaidBills(open.map((s) => s.subscriptionId)) : { count: 0, cents: 0, dueAt: null };
  const name = (s: (typeof live)[number]) => s.productName ?? "Subscription";
  const options = [...open.map((s) => ({ value: s.subscriptionId, label: name(s) })), ...(open.length > 1 ? [{ value: "all", label: "All packages" }] : [])];
  return (
    <section className="panel pad">
      <h3>Client asked to cancel</h3>
      {off && (
        <div>
          <p>Offboarding in progress: <strong>{stageLabel(currentStage(parseChecks(off.checks)))}</strong>. <a href="/offboarding">Open the offboarding</a></p>
          <StayingButton offboardingId={off.id} />
        </div>
      )}
      {scheduled.map((s) => {
        const r = info.get(s.subscriptionId)!;
        return (
          <div key={s.subscriptionId}>
            <p>
              <strong>{name(s)}</strong> cancels on {fmtDate(r.cancelAt!)}
              {r.cancelReason ? `: ${r.cancelReason}` : ""}. They keep service until then.
            </p>
            {!off && <KeepButton clientId={clientId} subscriptionId={s.subscriptionId} />}
          </div>
        );
      })}
      {options.length > 0 ? (
        <>
          <p className="muted">Ends billing in Stripe. By default the client keeps service until the end of the current period (the month already billed). It also opens the offboarding and emails the team. Nothing is refunded automatically.</p>
          {unpaid.count > 0 && (
            <p className="form-error">
              They have {unpaid.count === 1 ? "an unpaid bill" : `${unpaid.count} unpaid bills`} of {formatUsd(unpaid.cents)}{unpaid.dueAt ? ` (due ${fmtDate(unpaid.dueAt)})` : ""}. Ending at the end of the period keeps it open and it is still collected. To waive it, void it in Stripe.
            </p>
          )}
          <CancelForm clientId={clientId} options={options} reasons={[...CANCEL_REASONS]} today={todayInTz()} />
        </>
      ) : null}
    </section>
  );
}
