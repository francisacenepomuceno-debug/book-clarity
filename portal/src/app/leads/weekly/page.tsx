import { can, requirePermission } from "@/auth/permissions";
import { PortalHeader } from "@/app/PortalHeader";
import { EmailWeeklyButton } from "../Forms";
import { buildWeekly, weeklyUpdateText } from "@/leads/weekly";

export const dynamic = "force-dynamic";

export default async function WeeklyPage() {
  const viewer = await requirePermission("leads.view");
  const text = weeklyUpdateText(await buildWeekly(), new Date());
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/leads">← Leads</a></p>
        <h2>Weekly leads update</h2>
        <p className="muted">Built from the pipeline in the same order as the pinned "Leads updates" post: onboarded, committed, active, pending introductions, referral relationships, older pipeline. Select all and paste it into the WhatsApp group.</p>
        <section className="panel pad">
          <textarea readOnly value={text} rows={24} style={{ width: "100%", font: "14px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace", padding: 12, border: "1px solid var(--line)", borderRadius: 6 }} />
        </section>
        {can(viewer.role, "leads.add") && (
          <section className="panel pad">
            <h3>Email it</h3>
            <p className="muted">Sends this update to every Owner and the Super Admin by email, through GHL like the other notices (only when Client notices are on).</p>
            <EmailWeeklyButton />
          </section>
        )}
      </main>
    </>
  );
}
