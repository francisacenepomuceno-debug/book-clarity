import { requirePermission, can } from "@/auth/permissions";
import { PortalHeader } from "@/app/PortalHeader";
import { db } from "@/lib/db";
import { listOffboardings, type OffboardingRow } from "@/offboarding/offboarding";
import { progress, REFUND_LABEL, STAGES, itemId, stageLabel, type RefundChoice } from "@/domain/offboarding";
import { fmtDate, todayInTz } from "@/lib/format";
import { listMissingOffboardings } from "@/offboarding/missing";
import { CheckBox, DetailsForm, MissingForm, StartForm, WithdrawButton } from "./Forms";

export const dynamic = "force-dynamic";

const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");
const daysSince = (d: Date, now: number) => Math.max(0, Math.floor((now - d.getTime()) / 86400_000));

export default async function OffboardingPage() {
  const viewer = await requirePermission("onboarding.view");
  const manage = can(viewer.role, "onboarding.manage");
  const canCancel = can(viewer.role, "clients.cancel");
  const [{ active, recent }, users, clients, missing] = await Promise.all([
    listOffboardings(),
    db.user.findMany({ orderBy: { name: "asc" } }),
    manage ? db.client.findMany({ where: { endedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true, companyName: true } }) : Promise.resolve([]),
    manage ? listMissingOffboardings() : Promise.resolve([]),
  ]);
  const team = users.filter((u) => can(u.role, "onboarding.manage")).map((u) => ({ id: u.id, name: u.name }));
  const nameOf = new Map(users.map((u) => [u.id, u.name]));
  const now = Date.now();
  const today = todayInTz();

  const card = (r: OffboardingRow, open: boolean) => {
    const prog = progress(r.checks);
    const finished = !!r.completedAt || !!r.withdrawnAt;
    return (
      <details key={r.id} className="panel pad" open={open}>
        <summary style={{ cursor: "pointer" }}>
          <a href={`/clients/${r.clientId}`}><strong>{r.clientName}</strong></a>
          {r.contactName && <> · {r.contactName}</>}
          {" · "}{r.withdrawnAt ? "Client stayed" : stageLabel(r.stage)}
          {" · "}{REFUND_LABEL[r.refund as RefundChoice] ?? r.refund}
          {" · asked "}{fmtDate(r.requestedAt)}
          {!finished && <span className="muted"> ({daysSince(r.requestedAt, now)} days ago)</span>}
          {r.completedAt && <span className="muted"> · finished {fmtDate(r.completedAt)}</span>}
        </summary>
        <div className="trk" style={{ margin: "8px 0" }}>{prog.map((g) => <i key={g.stage} title={`${g.label}: ${g.done}/${g.total}`} className={g.state === "done" ? "d" : g.state === "current" ? "c" : undefined} />)}</div>
        <p className="muted">
          {r.email ?? "no email"} · Last service date: {r.lastServiceDate ? fmtDate(r.lastServiceDate) : "not set"} · Last month to close: {r.lastCloseMonth ?? "not set"} · Bookkeeping Manager: {r.ownerUserId ? nameOf.get(r.ownerUserId) ?? "—" : "no one yet"}
          {r.refundNote && <> · Refund note: {r.refundNote}</>}
          {r.notes && <> · Notes: {r.notes}</>}
        </p>
        {r.refund === "REFUND" && !finished && <p className="muted">Refund decided. Make it from the <a href={`/clients/${r.clientId}`}>client page</a> (Refund in full).</p>}
        {manage && !r.withdrawnAt && <DetailsForm offboardingId={r.id} lastServiceDate={iso(r.lastServiceDate)} lastCloseMonth={r.lastCloseMonth ?? ""} ownerUserId={r.ownerUserId ?? ""} notes={r.notes ?? ""} team={team} />}
        {STAGES.map((st, n) => {
          const g = prog[n];
          return (
            <div key={st.key} style={{ marginTop: 10 }}>
              <h4 style={{ margin: "4px 0" }}>{n + 1}. {st.label} <span className="muted">({g.done}/{g.total})</span></h4>
              {st.items.map((it) => {
                const c = r.checks[itemId(st.key, it.key)];
                return <CheckBox key={it.key} offboardingId={r.id} item={itemId(st.key, it.key)} label={it.label} checked={!!c} note={c ? `${fmtDate(new Date(c.at))}${c.by ? ` by ${nameOf.get(c.by) ?? "staff"}` : ""}` : null} disabled={!manage || !!r.withdrawnAt} />;
              })}
            </div>
          );
        })}
        {canCancel && !finished && <p><WithdrawButton offboardingId={r.id} /></p>}
      </details>
    );
  };

  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/">← All clients</a></p>
        <h2>Offboarding</h2>
        <p className="muted">Starts when a client asks to cancel (with a refund or without). Then five stages, each a checklist; it is finished when every item is ticked. Each one also shows on the <a href="/reports/biweekly">Bi-weekly report</a> next to the client's cancellation, with the stage it is at.</p>
        {manage && (
          <section className="panel pad">
            <h3>Log a cancellation by hand</h3>
            <p className="muted">To cancel a client, open their page and press <strong>Client asked to cancel</strong>: it cancels in Stripe, opens the offboarding here at step 1 and emails the team. Use this form only for a client who already cancelled in Stripe (or outside the portal) and needs the checklist.</p>
            <StartForm clients={clients.map((c) => ({ id: c.id, label: c.companyName ? `${c.companyName} (${c.name})` : c.name }))} team={team} today={today} />
          </section>
        )}
        {manage && missing.length > 0 && (
          <section className="panel pad">
            <h3>Cancelled, no offboarding yet: {missing.length}</h3>
            <p className="muted">Clients whose subscription ended in the last 180 days or is set to end, with nothing else still active. They were cancelled before the button existed or straight in Stripe. Check the day they asked, choose refund or no refund and press Start: nothing is sent and Stripe is not touched. Pauses, merges, discounts and price changes are not listed.</p>
            {missing.map((m) => (
              <div key={m.clientId} style={{ marginTop: 10 }}>
                <a href={`/clients/${m.clientId}`}><strong>{m.clientName}</strong></a>
                {m.contactName && <> · {m.contactName}</>}
                {" · "}{m.state} {fmtDate(new Date(`${m.endsOn}T12:00:00Z`))}
                {m.reason && <span className="muted"> · {m.reason}</span>}
                {!m.requestedKnown && <span className="muted"> · the day they asked isn't recorded: the end day is filled in, change it if you know better</span>}
                <MissingForm clientId={m.clientId} requestedOn={m.requestedOn} endsOn={m.endsOn} today={today} team={team} />
              </div>
            ))}
          </section>
        )}
        <h3>In progress: {active.length}</h3>
        {active.length === 0 ? <p className="muted">No offboardings in progress.</p> : active.map((r) => card(r, true))}
        {recent.length > 0 && (<><h3>Finished or called off (30 days)</h3>{recent.map((r) => card(r, false))}</>)}
      </main>
    </>
  );
}
