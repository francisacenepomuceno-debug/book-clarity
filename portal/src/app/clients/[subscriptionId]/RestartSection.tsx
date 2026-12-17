import type { Role } from "@prisma/client";
import { can } from "@/auth/permissions";
import { subscriptionsOf } from "@/clients/subscriptions";
import { db } from "@/lib/db";
import { todayInTz } from "@/lib/format";
import { RestartForm } from "./RestartForms";

/** Super Admin and Owners: start a new subscription for a client whose earlier one was cancelled (e.g. by Stripe after a failed payment). */
export async function RestartSection({ clientId, role }: { clientId: string; role: Role }) {
  if (!can(role, "clients.cancel")) return null;
  const c = await db.client.findUnique({ where: { id: clientId } });
  if (!c || c.type === "ACE" || !c.stripeCustomerId) return null;
  const subs = await subscriptionsOf(c);
  if (!subs.some((s) => s.endedAt)) return null;
  const packages = await db.package.findMany({ where: { active: true, stripePriceId: { not: null } }, orderBy: { name: "asc" } });
  if (!packages.length) return null;
  const lastEnded = [...subs].reverse().find((s) => s.endedAt && s.packageId);
  return (
    <section className="panel pad">
      <h3>Restart subscription</h3>
      <p className="muted">
        Starts a new Stripe subscription using the client&apos;s saved payment method. Nothing is charged before the first charge date; pick today to bill right away.
        Unpaid bills from the cancelled subscription stay open and are not collected by this.
      </p>
      <RestartForm
        clientId={c.id}
        options={packages.map((p) => ({ id: p.id, name: p.name, monthlyCents: p.monthlyPriceCents }))}
        today={todayInTz()}
        defaultPackageId={lastEnded?.packageId ?? c.packageId ?? packages[0].id}
      />
    </section>
  );
}
