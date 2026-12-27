import { notFound } from "next/navigation";
import { can, requirePermission } from "@/auth/permissions";
import { PortalHeader } from "@/app/PortalHeader";
import { leadDetail } from "@/leads/queries";
import { canWorkPipeline, getLeadSettings } from "@/leads/service";
import { listPackages } from "@/packages/packages";
import { STAGE_LABEL, leadTag } from "@/leads/domain";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { formatUsd } from "@/lib/money";
import { ConvertForm, EditLeadForm, MoveStageForm, NoteForm } from "../Forms";

export const dynamic = "force-dynamic";

export default async function LeadPage({ params }: { params: Promise<{ id: string }> }) {
  const viewer = await requirePermission("leads.view");
  const { id } = await params;
  const d = await leadDetail(id);
  if (!d) notFound();
  const { lead, execs, client } = d;
  const settings = await getLeadSettings();
  const work = canWorkPipeline(viewer, settings);
  const packages = work && !lead.convertedClientId ? (await listPackages()).filter((p) => p.active).map((p) => ({ id: p.id, name: p.name })) : [];
  const shares = (lead.commissionShares ?? []) as { executiveId: string; ratePercent: number }[];
  const execName = new Map(execs.map((e) => [e.id, e.name]));
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/leads">← All leads</a></p>
        <h2>{lead.companyName || lead.contactName} <span className="badge">{STAGE_LABEL[lead.stage]}</span>{lead.unsubscribedAt && <> <span className="badge" title={`Unsubscribed ${fmtDate(lead.unsubscribedAt)}: no bulk email goes to this lead`}>Unsubscribed</span></>}</h2>
        <p className="muted">
          {lead.companyName ? `${lead.contactName} · ` : ""}{lead.email ?? "no email"} · {lead.phone ?? "no phone"} · {lead.website ? <a href={lead.website} target="_blank" rel="noreferrer">{lead.website.replace(/^https?:\/\//, "")}</a> : "no website"}
          {(lead.trade || lead.state || lead.estimatedRevenueCents) && <><br />{[lead.trade, lead.state, lead.estimatedRevenueCents ? `about ${formatUsd(lead.estimatedRevenueCents)} a year` : "revenue unknown"].filter(Boolean).join(" · ")}</>}
          <br /><span className="plan-badge">{leadTag(lead).label}</span>{lead.sourceTag ? ` · ${lead.sourceTag}` : ""} · added {fmtDate(lead.createdAt)}
          {lead.nurtureEnrolledAt && <> · in the nurture follow-up since {fmtDate(lead.nurtureEnrolledAt)}</>}
          {lead.stage === "LOST" && lead.lostReason && <> · lost: {lead.lostReason}</>}
        </p>
        {client && <p>Became a client: <a href={`/clients/${client.stripeSubscriptionId ?? client.id}`}>{client.companyName || client.name}</a>. <a href="/onboarding">Follow their onboarding</a>.</p>}
        {work && !lead.convertedClientId && (
          <>
            <section className="panel pad">
              <h3>Move this lead</h3>
              <MoveStageForm leadId={lead.id} stage={lead.stage} />
              <p className="muted">Lost needs a reason. "Not now" (or Nurture) signs them up for the follow-up emails when that is connected in GHL.</p>
            </section>
            <section className="panel pad">
              <h3>They said yes: start onboarding</h3>
              <p className="muted">Creates the client, sends their onboarding link{lead.email ? ` to ${lead.email}` : ""}, and sets the commission split below on the client.</p>
              <ConvertForm leadId={lead.id} packages={packages} />
            </section>
          </>
        )}
        <section className="panel pad">
          <h3>Notes and history</h3>
          {can(viewer.role, "leads.add") && <NoteForm leadId={lead.id} />}
          <table>
            <tbody>
              {lead.events.map((e) => (
                <tr key={e.id}>
                  <td className="muted" style={{ whiteSpace: "nowrap" }}>{fmtDateTime(e.createdAt)}</td>
                  <td>{e.authorName ?? "System"}</td>
                  <td>
                    {e.kind === "STAGE" && <><strong>{e.fromStage ? STAGE_LABEL[e.fromStage] : ""} → {e.toStage ? STAGE_LABEL[e.toStage] : ""}</strong>{e.text ? ` · ${e.text}` : ""}</>}
                    {e.kind === "CREATED" && <>Lead added{e.text ? ` (${e.text})` : ""}</>}
                    {e.kind === "NOTE" && e.text}
                    {e.kind === "NURTURE" && <>Nurture follow-up: {e.text}</>}
                    {e.kind === "CONVERTED" && <strong>{e.text}</strong>}
                    {e.kind === "EDITED" && <span className="muted">Details edited</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="panel pad">
          <h3>Details, discount and commission</h3>
          {work && !lead.convertedClientId ? (
            <EditLeadForm
              lead={{ id: lead.id, contactName: lead.contactName, companyName: lead.companyName ?? "", email: lead.email ?? "", phone: lead.phone ?? "", website: lead.website ?? "", nextFollowUpOn: lead.nextFollowUpOn ? lead.nextFollowUpOn.toISOString().slice(0, 10) : "", discountNote: lead.discountNote ?? "", shares }}
              execs={execs.map((e) => ({ id: e.id, name: e.name }))}
            />
          ) : (
            <p>
              {lead.discountNote ? <>Discount / fee waiver: {lead.discountNote}<br /></> : null}
              Commission: {shares.length ? shares.map((s) => `${execName.get(s.executiveId) ?? "Someone"} ${s.ratePercent}%`).join(", ") : "not set"}
              {lead.nextFollowUpOn ? <><br />Follow up on {fmtDate(lead.nextFollowUpOn)}</> : null}
            </p>
          )}
        </section>
      </main>
    </>
  );
}
