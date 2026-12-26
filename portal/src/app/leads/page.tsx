import { can, requirePermission } from "@/auth/permissions";
import { db } from "@/lib/db";
import { PortalHeader } from "@/app/PortalHeader";
import { listLeads, stageCounts, tagCounts, type LeadFilter } from "@/leads/queries";
import { rejectedCount } from "@/leads/rejected";
import { canWorkPipeline, countLeadsNeedingCommission, getLeadSettings } from "@/leads/service";
import { STAGES, STAGE_LABEL, TARGET_STATES, daysBetween, leadTag } from "@/leads/domain";
import { formatUsd } from "@/lib/money";
import { fmtDate } from "@/lib/format";
import { AddLeadForm, BackfillCommissionForm, BulkEmailForm, ImportLeadsForm, SettingsForm } from "./Forms";

export const dynamic = "force-dynamic";

type SP = { stage?: string; source?: string; partner?: string; website?: string; state?: string; q?: string };
const href = (sp: SP, change: Partial<SP>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...sp, ...change })) if (v) q.set(k, v);
  return `/leads${q.toString() ? `?${q}` : ""}`;
};

export default async function LeadsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const viewer = await requirePermission("leads.view");
  const sp = await searchParams;
  const filter: LeadFilter = { stage: sp.stage, source: sp.source, partnerId: sp.partner, website: sp.website === "yes" || sp.website === "no" ? sp.website : undefined, state: sp.state, q: sp.q };
  const [leads, counts, settings, partners, tags, rejected] = await Promise.all([listLeads(filter), stageCounts(), getLeadSettings(), db.referralPartner.findMany({ where: { active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }), tagCounts(), rejectedCount()]);
  const work = canWorkPipeline(viewer, settings);
  const canAdd = can(viewer.role, "leads.add");
  const clientRows = canAdd ? await db.client.findMany({ select: { id: true, name: true, companyName: true } }) : [];
  const clientOpts = clientRows.map((c) => ({ id: c.id, name: c.companyName ? `${c.companyName} (${c.name})` : c.name })).sort((a, b) => a.name.localeCompare(b.name));
  const superAdmin = can(viewer.role, "settings.manage");
  const needCommission = superAdmin ? await countLeadsNeedingCommission() : 0;
  const owner = settings.ownerUserId ? await db.user.findUnique({ where: { id: settings.ownerUserId }, select: { name: true } }) : null;
  const [users, execs] = superAdmin ? await Promise.all([db.user.findMany({ where: { role: { in: ["OWNER", "SUPER_ADMIN"] } }, orderBy: { name: "asc" }, select: { id: true, name: true } }), db.executive.findMany({ where: { active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } })]) : [[], []];
  const now = new Date();
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const filtered = !!(sp.stage || sp.source || sp.partner || sp.website || sp.state || sp.q);
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/">← All clients</a></p>
        <h2>Leads</h2>
        <p className="muted">The sales pipeline in front of onboarding. {owner ? <>{owner.name} works the pipeline; everyone with access can see it.</> : "Any Owner can work the pipeline until the Super Admin picks an owner."} <a href="/leads/weekly">Weekly update</a> · <a href="/leads/partners">Referral partners</a> · <a href="/leads/rejected">Rejected leads</a> · <a href="/leads/profile">Ideal lead profile</a></p>
        {canAdd && (
          <section className="panel pad">
            <h3>Add a lead</h3>
            <p className="muted">An email or a phone number is needed. Leads from the lead finder must have both, and a website is welcome but optional.</p>
            <AddLeadForm partners={partners.map((p) => ({ id: p.id, name: p.name }))} clients={clientOpts} />
            <details style={{ marginTop: 12 }}>
              <summary>Import many leads from a spreadsheet</summary>
              <p className="muted">Save the sheet as a CSV with the columns Name, Company, Email, Phone, Notes (first row). Choose a sender (such as Albert) to credit every row to them, or leave it on &quot;Use each row&apos;s Referred by&quot; and add a Referred by column: a referral partner or someone already in commissions is credited at 10%, and anyone new becomes an affiliate at 10% (you then ask them for a W-9). The Notes become each lead&apos;s first note. People who are already a lead or a client are skipped, and so is anyone with no email or phone.</p>
              <ImportLeadsForm partners={partners.map((p) => ({ id: p.id, name: p.name }))} />
            </details>
          </section>
        )}
        <section className="panel pad">
          <h3>Pipeline: {total} lead{total === 1 ? "" : "s"}</h3>
          <div className="chips">
            <a className={`chip${!sp.source && !sp.partner ? " on" : ""}`} href={href(sp, { source: undefined, partner: undefined })}>All leads</a>
            {partners.filter((p) => tags.byPartner.has(p.id)).map((p) => <a key={p.id} className={`chip${sp.partner === p.id ? " on" : ""}`} href={href(sp, sp.partner === p.id ? { source: undefined, partner: undefined } : { source: "PARTNER", partner: p.id })}>Referral from {p.name} ({tags.byPartner.get(p.id)})</a>)}
            <a className={`chip${sp.source === "BOT" ? " on" : ""}`} href={href(sp, sp.source === "BOT" ? { source: undefined, partner: undefined } : { source: "BOT", partner: undefined })}>Bot leads ({tags.bot})</a>
            <a className={`chip${sp.source === "MANUAL" ? " on" : ""}`} href={href(sp, sp.source === "MANUAL" ? { source: undefined, partner: undefined } : { source: "MANUAL", partner: undefined })}>Added by hand ({tags.manual})</a>
            <a className="chip" href="/leads/rejected">Rejected leads ({rejected})</a>
            <form action="/leads" style={{ marginLeft: "auto", flex: "0 1 320px" }}>
              {Object.entries(sp).filter(([k, v]) => v && k !== "q").map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
              <input name="q" defaultValue={sp.q} style={{ width: "100%" }} placeholder="Search name, company, email, phone" />
            </form>
          </div>
          <div className="strip">
            {STAGES.map((s) => (
              <a key={s.key} href={href(sp, { stage: sp.stage === s.key ? undefined : s.key })} className={`stage${sp.stage === s.key ? " on" : ""}`} title={s.help}>
                <div className="l">{s.label}</div><div className="n">{counts[s.key] ?? 0}</div>
              </a>
            ))}
          </div>
          <div className="chips">
            <a className={`chip${!filtered ? " on" : ""}`} href="/leads">All</a>
            <a className={`chip${sp.stage === "active" ? " on" : ""}`} href={href(sp, { stage: sp.stage === "active" ? undefined : "active" })}>Being worked</a>
            {TARGET_STATES.map((st) => <a key={st} className={`chip${sp.state === st ? " on" : ""}`} href={href(sp, { state: sp.state === st ? undefined : st })}>{st}</a>)}
            <a className={`chip${sp.website === "yes" ? " on" : ""}`} href={href(sp, { website: sp.website === "yes" ? undefined : "yes" })}>Has a website</a>
            <a className={`chip${sp.website === "no" ? " on" : ""}`} href={href(sp, { website: sp.website === "no" ? undefined : "no" })}>No website</a>
          </div>
          {leads.length === 0 ? <p className="muted">No leads match.</p> : (
            <table className="pipeline-table">
              <thead><tr><th>Lead</th><th>Contact</th><th>Website</th><th>Source</th><th>Stage</th><th>In stage</th><th>Follow up</th></tr></thead>
              <tbody>
                {leads.map((l) => {
                  const days = daysBetween(l.stageChangedAt, now);
                  const overdue = l.nextFollowUpOn && l.nextFollowUpOn <= now && l.stage !== "LOST" && l.stage !== "COMMITTED";
                  return (
                    <tr key={l.id}>
                      <td><a href={`/leads/${l.id}`}><strong>{l.companyName || l.contactName}</strong></a>{l.companyName && <div>{l.contactName}</div>}<div className="muted">{[l.trade, l.state, l.estimatedRevenueCents ? `~${formatUsd(l.estimatedRevenueCents)}/yr` : null].filter(Boolean).join(" · ")}</div></td>
                      <td>{l.email ?? "—"}<div className="muted">{l.phone ?? ""}</div></td>
                      <td>{l.website ? <a href={l.website} target="_blank" rel="noreferrer">{l.website.replace(/^https?:\/\//, "")}</a> : <span className="muted">none</span>}</td>
                      <td><span className="plan-badge">{leadTag(l).label}</span>{l.sourceTag && !l.partner && <div className="muted">{l.sourceTag}</div>}</td>
                      <td>{STAGE_LABEL[l.stage]}{l.stage === "LOST" && l.lostReason && <div className="muted">{l.lostReason}</div>}{l.convertedClientId && <div className="muted">client</div>}</td>
                      <td>{days === 0 ? "today" : `${days}d`}</td>
                      <td>{l.nextFollowUpOn ? <span className={overdue ? "days bad" : undefined}>{fmtDate(l.nextFollowUpOn)}</span> : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
        {work && leads.some((l) => l.email) && (
          <section className="panel pad">
            <h3>Email these leads</h3>
            <p className="muted">Sends one email to everyone in the list above who has an email address (use the filters to narrow it). It goes out through GHL like every other notice, and only when Client notices are on.</p>
            <BulkEmailForm filter={{ stage: sp.stage, source: sp.source, partnerId: sp.partner, website: sp.website, state: sp.state, q: sp.q }} count={leads.filter((l) => l.email && !l.convertedClientId).length} />
          </section>
        )}
        {superAdmin && (
          <section className="panel pad">
            <h3>Who owns the pipeline</h3>
            <p className="muted">The owner moves leads, edits them and hands them to onboarding. Everyone else with access can look and leave notes. New leads start with a 10% commission: all to the referral partner's executive when a partner sent it (Albert gets all of it), the choice below for bot leads, and the owner otherwise. Owners can change it on each lead.</p>
            <SettingsForm users={users} execs={execs} ownerUserId={settings.ownerUserId ?? ""} ownerExecutiveId={settings.ownerExecutiveId ?? ""} botCommission={settings.botCommission} />
            <p className="muted" style={{ marginTop: 12 }}>Leads added before these settings were chosen can have no commission. This gives each open lead with none the commission a new lead would get today (not lost, not yet a client; leads that already have one are left alone). Save the settings first.</p>
            <BackfillCommissionForm count={needCommission} />
          </section>
        )}
      </main>
    </>
  );
}
