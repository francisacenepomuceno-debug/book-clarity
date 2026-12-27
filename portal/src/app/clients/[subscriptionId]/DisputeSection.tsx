import type { Role } from "@prisma/client";
import { can } from "@/auth/permissions";
import { db } from "@/lib/db";
import { fmtDate } from "@/lib/format";
import { formatUsd } from "@/lib/money";
import { disputeReasonText } from "@/stripe/handlers/dispute";

const OPEN = new Set(["needs_response", "under_review", "warning_needs_response", "warning_under_review"]);

/** Chargebacks on this client's payments: what is open (and the last day to respond) and how past ones ended. */
export async function DisputeSection({ clientId, role }: { clientId: string; role: Role }) {
  if (!can(role, "payments.viewAmounts")) return null;
  const rows = await db.dispute.findMany({ where: { clientId }, orderBy: { openedAt: "desc" } });
  if (rows.length === 0) return null;
  const open = rows.filter((r) => OPEN.has(r.status));
  return (
    <section className="panel pad">
      <h3 className={open.length ? "s-SUSPENDED" : undefined}>{open.length ? `${open.length} open chargeback${open.length === 1 ? "" : "s"}` : "Chargebacks"}</h3>
      <ul className="plain">
        {rows.map((r) => (
          <li key={r.id}>
            <strong>{formatUsd(r.amountCents)}</strong> · {fmtDate(r.openedAt)} · {disputeReasonText(r.reason)} ·{" "}
            {OPEN.has(r.status) ? <>open{r.dueBy && <>, respond by <strong>{fmtDate(r.dueBy)}</strong></>}</> : r.status === "lost" ? "lost (commission taken back)" : r.status === "won" ? "won" : r.status.replace(/_/g, " ")}{" "}
            <a href={`https://dashboard.stripe.com/disputes/${r.stripeDisputeId}`} target="_blank" rel="noreferrer">Open in Stripe</a>
          </li>
        ))}
      </ul>
    </section>
  );
}
