import type { Role } from "@prisma/client";
import { can } from "@/auth/permissions";
import { db } from "@/lib/db";
import { fmtDate } from "@/lib/format";
import { formatUsd } from "@/lib/money";
import { RetryChargeForm } from "./RetryChargeForms";

/** Super Admin and Owners: charge an unpaid monthly bill again with the saved payment method, even if its subscription was cancelled. */
export async function RetryChargeSection({ clientId, role }: { clientId: string; role: Role }) {
  if (!can(role, "clients.cancel")) return null;
  const c = await db.client.findUnique({ where: { id: clientId } });
  if (!c || !c.stripeCustomerId) return null;
  const open = await db.invoice.findMany({ where: { clientId, kind: "SUBSCRIPTION", status: "open", processingSince: null }, orderBy: { periodEnd: "desc" } });
  if (!open.length) return null;
  return (
    <section className="panel pad">
      <h3>Charge an unpaid bill again</h3>
      <p className="muted">
        Charges the bill to the client&apos;s saved payment method right now. If their bank returned the last attempt for insufficient funds, make sure they have the money or a new method first, or it will bounce again.
      </p>
      {open.map((i) => (
        <div key={i.id} className="exec-row">
          <span>{i.servicePeriodStart && i.servicePeriodEnd ? `${fmtDate(i.servicePeriodStart)} – ${fmtDate(i.servicePeriodEnd)}` : "Unpaid invoice"}{i.firstFailedAt ? <span className="muted"> · failed {fmtDate(i.firstFailedAt)}</span> : null}</span>
          <RetryChargeForm invoiceId={i.id} amount={formatUsd(i.totalCents - i.amountPaidCents)} />
        </div>
      ))}
    </section>
  );
}
