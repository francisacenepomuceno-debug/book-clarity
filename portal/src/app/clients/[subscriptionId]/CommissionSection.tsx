import type { Role } from "@prisma/client";
import { can } from "@/auth/permissions";
import { commissionProgress } from "@/commissions/statements";
import { explainUnearnedPayments } from "@/commissions/engine";
import { db } from "@/lib/db";
import { formatUsd } from "@/lib/money";
import { fmtDate } from "@/lib/format";
import { todayInTz } from "@/lib/format";
import { CommissionForm, CountPaymentForm, PackageTermsForm } from "@/app/commissions/Forms";

/** Commission owner/split and progress for one client (Owners and Super Admin only). */
export async function CommissionSection({ clientId, formKey, role }: { clientId: string; formKey: string; role: Role }) {
  if (!can(role, "commissions.view")) return null;
  const client = await db.client.findUniqueOrThrow({ where: { id: clientId } });
  const progress = await commissionProgress(clientId);
  const unearned = await explainUnearnedPayments(clientId);
  const executives = await db.executive.findMany({ where: { active: true }, orderBy: { name: "asc" } });
  const current = progress.split.map((s) => ({ executiveId: executives.find((e) => e.name === s.executiveName)?.id ?? "", ratePercent: s.ratePercent }));
  return (
    <section className="panel pad" id="commission" style={{ marginTop: 16 }}>
      <h3>Commission</h3>
      <p className="muted">
        {progress.split.length > 0 ? `Who earns: ${progress.split.map((s) => `${s.executiveName} ${s.ratePercent}%`).join(" + ")}` : "No commission owner yet"}
        {client.type === "ACE" ? " · ACE months 1–6 are paid as a lump sum when the batch is paid" : ""}
      </p>
      {[
        { key: "main", subscriptionId: progress.mainSubscriptionId ?? formKey, name: progress.mainPackageName ?? "Main package", ended: false, windowIsDefault: client.commissionWindowMonths == null, p: progress },
        ...progress.otherPackages.map((o) => ({ key: o.subscriptionId, subscriptionId: o.subscriptionId, name: o.packageName, ended: o.ended, windowIsDefault: o.windowMonths === 12, p: o })),
      ].map((c) => (
        <div key={c.key} style={{ borderTop: "1px solid var(--border, #2a2f4a)", paddingTop: 10, marginTop: 10 }}>
          <strong>{c.name}{c.ended ? " (ended)" : ""}</strong>
          <p style={{ margin: "4px 0" }}>
            {c.p.earnedMonths} of {c.p.windowMonths} paid months earned · {c.p.remainingMonths} left
            {c.p.remainingMonths > 0 ? ` · the next payment is #${c.p.earnedMonths + 1}` : " · done"}
          </p>
          <p className="muted" style={{ margin: "4px 0" }}>
            {c.p.monthsBefore} earned before the portal + {c.p.paidInPortal} paid since the portal saw them
          </p>
          {can(role, "commissions.markPaid") && c.subscriptionId.startsWith("sub_") && (
            <PackageTermsForm subscriptionId={c.subscriptionId} pageKey={formKey} windowMonths={c.p.windowMonths} monthsBefore={c.p.monthsBefore} windowIsDefault={c.windowIsDefault} />
          )}
        </div>
      ))}
      {unearned.length > 0 && (
        <div className="notice">
          <strong>Paid, but no commission yet</strong>
          <ul className="plain">
            {unearned.map((u) => (
              <li key={u.invoiceId}>
                {formatUsd(u.amountCents)} paid {fmtDate(u.paidAt)}: {u.reason}
                {can(role, "commissions.markPaid") && (u.code === "history" || u.code === "ready") && <CountPaymentForm invoiceId={u.invoiceId} pageKey={formKey} />}
              </li>
            ))}
          </ul>
        </div>
      )}
      {can(role, "commissions.markPaid") &&
        (executives.length === 0 ? (
          <p className="muted">Add executives on the <a href="/commissions">Commissions</a> page first.</p>
        ) : (
          <CommissionForm subscriptionId={formKey} executives={executives.map((e) => ({ id: e.id, name: e.name }))} current={current} today={todayInTz()} />
        ))}
    </section>
  );
}
