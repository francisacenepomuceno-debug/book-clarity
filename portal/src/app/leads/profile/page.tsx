import { requirePermission } from "@/auth/permissions";
import { PortalHeader } from "@/app/PortalHeader";
import { buildProfile } from "@/leads/profile";
import { formatUsd } from "@/lib/money";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const viewer = await requirePermission("leads.view");
  const p = await buildProfile();
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/leads">← Leads</a></p>
        <h2>Ideal lead profile</h2>
        <p className="muted">What today's {p.clients} client{p.clients === 1 ? "" : "s"} have in common, read live from the portal. Point the lead finder at businesses like these.</p>
        <section className="panel pad">
          <h3>What a lead must have</h3>
          <ul>
            <li><strong>A home-service business</strong>: roofing, siding, HVAC, plumbing, landscaping, general contracting and similar trades, like most of our clients.</li>
            <li><strong>In Florida or Georgia.</strong> Anything in another state is rejected.</li>
            <li><strong>Doing at least $200,000 a year.</strong> The bot sends its revenue estimate; anything it puts under $200k is rejected. If it can't estimate, the lead still comes in and shows "revenue unknown" for Jose to check on the call.</li>
            <li><strong>A mobile phone number</strong> (10-digit US). Landlines and VoIP numbers are turned away.</li>
            <li><strong>An email address.</strong></li>
            <li><strong>A website is preferred</strong> (it shows a real, running business) <strong>but not required.</strong> It is stored on the lead and can be filtered on the Leads page.</li>
            <li>Not already a lead or a client (checked by email and phone).</li>
          </ul>
          <p className="muted">Leads outside Florida and Georgia, under $200k, or missing a mobile or email are rejected by the intake and never reach the pipeline.</p>
        </section>
        <section className="panel pad">
          <h3>Our clients today</h3>
          {p.clients === 0 ? <p className="muted">No clients yet.</p> : (
            <>
              <p>{p.withPhoneAndEmail} of {p.clients} have both a phone number and an email on file{p.avgMonthlyCents ? ` · average package ${formatUsd(p.avgMonthlyCents)} a month` : ""}.</p>
              <div className="strip">
                {p.byPackage.map((x) => <div key={x.name} className="stage"><div className="l">{x.name}</div><div className="n">{x.count}</div></div>)}
              </div>
              <h4>Business type (words in company names)</h4>
              <p>{p.keywords.length ? p.keywords.map((k) => `${k.word} (${k.count})`).join(" · ") : <span className="muted">Not enough repeats yet to see a pattern.</span>}</p>
              <h4>States</h4>
              <p>{p.byState.length ? p.byState.map((s) => `${s.state} (${s.count})`).join(" · ") : <span className="muted">No billing states on file.</span>}</p>
            </>
          )}
        </section>
        <section className="panel pad">
          <h3>Connecting the lead finder</h3>
          <p>Have the bot POST to <code>/api/leads/intake</code> with the header <code>Authorization: Bearer &lt;LEADS_INTAKE_TOKEN&gt;</code> (set that token in Vercel). Up to 100 leads per request:</p>
          <pre style={{ overflowX: "auto", padding: 12, background: "var(--bg, #f6f7fb)", borderRadius: 6 }}>{`{ "leads": [{
  "externalId": "scraper-1042",
  "companyName": "Valle Roofing",
  "contactName": "Maria Valle",
  "email": "maria@valleroofing.com",
  "phone": "(305) 555-0142",
  "phoneType": "mobile",
  "website": "valleroofing.com",
  "state": "FL",
  "trade": "Roofing",
  "estimatedAnnualRevenue": 450000,
  "sourceTag": "lead-finder:roofing-fl"
}] }`}</pre>
          <p className="muted">The reply lists each lead as created, duplicate or rejected (with the reason). Each new lead appears as "New lead" and the pipeline owner is emailed.</p>
        </section>
      </main>
    </>
  );
}
