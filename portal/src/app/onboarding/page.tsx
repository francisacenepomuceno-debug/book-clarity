import { requirePermission, can } from "@/auth/permissions";
import { listOnboardings } from "@/onboarding/overview";
import { listPackages } from "@/packages/packages";
import { listBatches } from "@/ace/batches";
import { stepLabel } from "@/domain/onboarding";
import { PIPELINE_STAGES, STUCK_DAYS, byLongestWait, daysSince, filterRows, isStuck, progressSegments, stageNote, summarize, waitingForUs } from "@/domain/pipeline";
import { fmtDate, fmtDateTime, todayInTz } from "@/lib/format";
import { PortalHeader } from "@/app/PortalHeader";
import { AddFromStripeForm, ConfirmButton, MarkStepDoneButton, NewClientForm, OwnerSelect, RemoveOnboardingButton, ResendLinkButton, WaiveFeeButton } from "./Forms";
import { db } from "@/lib/db";
import { getOnboardingSettings } from "@/settings/onboarding";
import { formatUsd } from "@/lib/money";

export const dynamic = "force-dynamic";

const STAGE_LABEL: Record<string, string> = { not_started: "Not started", details: "Details", agreement: "Agreement", questionnaire: "Questionnaire", payment: "Payment", call: "Booking call", done: "Done" };

type SP = { stage?: string; show?: string; type?: string };

function href(sp: SP, change: Partial<SP>): string {
  const m = { ...sp, ...change };
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(m)) if (v) q.set(k, v);
  const s = q.toString();
  return `/onboarding${s ? `?${s}` : ""}`;
}

export default async function OnboardingPage({ searchParams }: { searchParams: Promise<SP> }) {
  const viewer = await requirePermission("onboarding.view");
  const sp = await searchParams;
  const [rows, packages, users, settings] = await Promise.all([listOnboardings(), listPackages(), db.user.findMany({ orderBy: { name: "asc" } }), getOnboardingSettings()]);
  const team = users.filter((u) => can(u.role, "onboarding.manage")).map((u) => ({ id: u.id, name: u.name }));
  const nameOf = new Map(users.map((u) => [u.id, u.name]));
  const defaultOwnerName = settings.defaultOwnerUserId ? nameOf.get(settings.defaultOwnerUserId) ?? null : null;
  // Owners and the Super Admin place a new ACE client in a slot while adding them; batches with no open slot are left out.
  const aceBatches = can(viewer.role, "ace.manage")
    ? (await listBatches())
        .filter((b) => b.packages.some((k) => k.open > 0))
        .map((b) => ({ id: b.id, label: `${fmtDate(b.purchasedAt)}${b.note ? ` · ${b.note}` : ""} (${b.packages.reduce((n, k) => n + k.open, 0)} open)`, packages: b.packages.map((k) => ({ id: k.packageId, name: k.name, open: k.open })) }))
    : undefined;
  const now = Date.now();
  const owner = can(viewer.role, "ace.manage");
  const manage = can(viewer.role, "onboarding.manage");
  const confirmer = can(viewer.role, "onboarding.confirm");
  const sum = summarize(rows, now);
  const shown = byLongestWait(filterRows(rows, { stage: sp.stage, stuck: sp.show === "stuck", type: sp.type }, now));
  const inProgress = rows.filter((r) => r.step !== "done").length;
  const stageSub = (s: { count: number; oldestDays: number; stuck: number }) => s.count === 0 ? "none" : s.stuck > 0 ? `${s.stuck} stuck · oldest ${s.oldestDays}d` : `oldest ${s.oldestDays}d`;
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/">← All clients</a></p>
        <h2>Onboarding</h2>
        {owner && <p><a href="/contracts">Signed agreements</a> · <a href="/settings/onboarding">Onboarding settings</a> (questionnaire, countersigner, booking link, signed-copy email, suspension)</p>}
        {manage && <p><a href="/settings/import/intake">Import client intake answers</a> from the intake form spreadsheet</p>}
        {manage && (
        <section className="panel pad">
          <h3>New client</h3>
          <p className="muted">Creates the client and emails (and texts, if a phone is given) their onboarding link: package, details, agreement, questionnaire, onboarding fee (not for ACE clients, who are prepaid), and booking the call.</p>
          <NewClientForm packages={packages.filter((p) => p.active).map((p) => ({ id: p.id, name: p.name, isCustom: p.isCustom }))} canSetPrices={can(viewer.role, "discounts.apply")} aceBatches={aceBatches} today={todayInTz()} />
        </section>)}
        {can(viewer.role, "discounts.apply") && (
        <section className="panel pad">
          <h3>Add a client who is already in Stripe</h3>
          <p className="muted">For a client signed up outside the portal whose subscription has not started yet (for example onboarding fee paid, first monthly charge scheduled). They are linked to their Stripe customer, so the subscription attaches to the same client when it starts, and they start in the pipeline as "Not started". Nothing is sent to the client. Find the ID (starts with cus_) on the customer's page in Stripe.</p>
          <AddFromStripeForm />
        </section>)}
        <section className="panel pad">
          <h3>Pipeline: {inProgress} in progress{sum.stuck > 0 && <> · <span style={{ color: "var(--bad)" }}>{sum.stuck} stuck</span> ({STUCK_DAYS}+ days without progress)</>}</h3>
          <div className="strip">
            {PIPELINE_STAGES.slice(0, 3).map((p) => {
              const s = sum.stages.find((x) => x.stage === p.key)!;
              return <a key={p.key} href={href(sp, { stage: sp.stage === p.key ? undefined : p.key })} className={`stage${s.stuck ? " hot" : ""}${sp.stage === p.key ? " on" : ""}`}><div className="l">{p.label}</div><div className="n">{s.count}</div><div className="s">{stageSub(s)}</div></a>;
            })}
            <a href={href(sp, { stage: sp.stage === "waiting" ? undefined : "waiting" })} className={`stage us${sum.waiting.count && sum.waiting.oldestDays >= STUCK_DAYS ? " hot" : ""}${sp.stage === "waiting" ? " on" : ""}`}><div className="l">Waiting for us</div><div className="n">{sum.waiting.count}</div><div className="s">{sum.waiting.count ? `countersign · oldest ${sum.waiting.oldestDays}d` : "countersign"}</div></a>
            {PIPELINE_STAGES.slice(3).map((p) => {
              const s = sum.stages.find((x) => x.stage === p.key)!;
              return <a key={p.key} href={href(sp, { stage: sp.stage === p.key ? undefined : p.key })} className={`stage${s.stuck ? " hot" : ""}${sp.stage === p.key ? " on" : ""}`}><div className="l">{p.label}</div><div className="n">{s.count}</div><div className="s">{stageSub(s)}</div></a>;
            })}
            <a href={href(sp, { stage: sp.stage === "done" ? undefined : "done" })} className={`stage${sp.stage === "done" ? " on" : ""}`}><div className="l">Done (30 days)</div><div className="n">{sum.done.count}</div><div className="s">{sum.done.avgDays != null ? `avg ${sum.done.avgDays} days start→done` : "none yet"}</div></a>
          </div>
          <div className="chips">
            <a className={`chip${!sp.stage && !sp.show && !sp.type ? " on" : ""}`} href="/onboarding">All in progress</a>
            <a className={`chip${sp.show === "stuck" ? " on" : ""}`} href={href(sp, { show: sp.show === "stuck" ? undefined : "stuck" })}>Stuck only</a>
            <a className={`chip${sp.type === "DIRECT" ? " on" : ""}`} href={href(sp, { type: sp.type === "DIRECT" ? undefined : "DIRECT" })}>Direct</a>
            <a className={`chip${sp.type === "ACE" ? " on" : ""}`} href={href(sp, { type: sp.type === "ACE" ? undefined : "ACE" })}>ACE</a>
            <span className="muted" style={{ marginLeft: "auto" }}>Showing {shown.length} · longest wait first{sp.stage ? ` · ${sp.stage === "waiting" ? "waiting for us" : STAGE_LABEL[sp.stage] ?? sp.stage}` : ""}</span>
          </div>
          {shown.length === 0 ? <p className="muted">No clients match.</p> : (
            <table className="pipeline-table">
              <thead>
                <tr><th>Client</th><th>Type</th><th>Package</th><th>Progress</th><th>Stage</th><th>In this stage</th><th>Call</th><th>Owner</th>{owner && <th>Onboarding fee</th>}<th>Action</th></tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const days = daysSince(r.lastProgressAt, now);
                  const stuck = isStuck(r, now);
                  const note = stageNote(r, now);
                  const wait = waitingForUs(r);
                  return (
                    <tr key={r.onboardingId}>
                      <td><a href={`/clients/${r.clientId}`}><strong>{r.name}</strong></a>{r.contactName && <div>{r.contactName}</div>}<span className="muted">{r.email}</span></td>
                      <td>{r.type === "ACE" ? "ACE" : "Direct"}</td>
                      <td>{r.packageName ?? "—"}</td>
                      <td><div className="trk">{progressSegments(r, now).map((g) => <i key={g.stage} title={STAGE_LABEL[g.stage]} className={g.state === "done" ? "d" : g.state === "current" ? "c" : g.state === "stuck" ? "x" : ""} />)}</div></td>
                      <td>{r.notStarted ? "Not started" : stepLabel(r.step, r.feeCents === 0)}{r.step === "quickbooks" && <div className="muted">{r.quickbooksInviteSentAt ? "client says the invite is sent: accept it in QuickBooks" : r.quickbooksInviteEmailedAt ? "waiting for the client to send the invite" : "invite email not sent yet"}</div>}{r.noShowCount > 0 && r.step === "call" && <div className="muted">missed {r.noShowCount === 1 ? "once" : `${r.noShowCount} times`} · asked to reschedule</div>}{wait && <div className="muted">signed · awaiting countersign</div>}</td>
                      <td>{r.step === "done" ? <span className="muted">Done</span> : <><span className={`days${stuck ? " bad" : days >= 2 ? " warn" : ""}`}>{days === 0 ? "today" : `${days} day${days === 1 ? "" : "s"}`}</span>{note && <div className="muted">{note}</div>}</>}</td>
                      <td>{r.callStatus === "booked" && r.callStartsAt ? fmtDateTime(r.callStartsAt) : r.callStatus === "cancelled" ? <span className="badge AT_RISK">Cancelled</span> : r.callBookedAt ? `Booked (${fmtDate(r.callBookedAt)})` : "—"}</td>
                      <td>{manage && r.step !== "done" ? <OwnerSelect onboardingId={r.onboardingId} current={r.ownerUserId} team={team} defaultName={defaultOwnerName} /> : (r.ownerUserId ? nameOf.get(r.ownerUserId) ?? "—" : defaultOwnerName ?? "—")}</td>
                      {owner && (
                        <td>
                          {r.feeCents === 0 ? "Waived" : r.feeCents != null ? formatUsd(r.feeCents) : "—"}{" "}
                          {r.feeWaivable && <WaiveFeeButton onboardingId={r.onboardingId} />}
                        </td>
                      )}
                      <td>
                        {wait && owner && <div><a href={`/contracts/${r.onboardingId}`}>Countersign</a></div>}
                        {confirmer && r.step === "held" && <><ConfirmButton onboardingId={r.onboardingId} kind="held" /><ConfirmButton onboardingId={r.onboardingId} kind="noshow" /></>}
                        {confirmer && r.callUnconfirmed && <><ConfirmButton onboardingId={r.onboardingId} kind="heldlate" /><ConfirmButton onboardingId={r.onboardingId} kind="noshow" /></>}
                        {confirmer && r.step === "quickbooks" && <><ConfirmButton onboardingId={r.onboardingId} kind="accepted" /><ConfirmButton onboardingId={r.onboardingId} kind="skipped" /></>}
                        {owner && r.step !== "done" && r.step !== "held" && r.step !== "quickbooks" && <MarkStepDoneButton onboardingId={r.onboardingId} stepLabel={stepLabel(r.step, r.feeCents === 0)} />}
                        {manage && r.step !== "done" && <ResendLinkButton onboardingId={r.onboardingId} label={r.step === "intake" ? "Resend intake link" : "Resend link"} />}
                        {owner && r.removable && <RemoveOnboardingButton onboardingId={r.onboardingId} />}
                        {manage && <input readOnly value={r.link} style={{ width: 140, marginTop: 4 }} />}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      </main>
    </>
  );
}
