import type { Role } from "@prisma/client";
import { can } from "@/auth/permissions";
import { mergeCandidates } from "@/clients/merge";
import { MergeForm } from "./MergeForm";

/** Owners / Super Admin: fold a duplicate client record into this one. */
export async function MergeSection({ clientId, role }: { clientId: string; role: Role }) {
  if (!can(role, "ace.manage")) return null;
  const options = await mergeCandidates(clientId);
  if (options.length === 0) return null;
  return (
    <section className="panel pad">
      <h3>Merge a duplicate</h3>
      <p className="muted">Is another record the same business? Merge it into this one: its invoices, subscriptions, commission lines, notes and onboarding move here, and the duplicate record is removed. Stripe isn&apos;t changed. This can&apos;t be undone.</p>
      <MergeForm clientId={clientId} options={options} />
    </section>
  );
}
