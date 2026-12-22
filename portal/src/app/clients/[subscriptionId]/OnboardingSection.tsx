import type { Role } from "@prisma/client";
import { can } from "@/auth/permissions";
import { db } from "@/lib/db";
import { nextStep, stepLabel } from "@/domain/onboarding";
import { SendIntakeButton } from "./SendIntakeButton";
import { AddToPipelineButton, ConfirmButton, MarkStepDoneButton } from "@/app/onboarding/Forms";
import { fmtDate, fmtDateTime } from "@/lib/format";

/** Intake answers imported from the GHL intake spreadsheet (kept on the client, apart from onboarding). */
export async function ImportedIntakeSection({ clientId, role }: { clientId: string; role: Role }) {
  if (!can(role, "onboarding.view")) return null;
  const c = await db.client.findUnique({ where: { id: clientId }, select: { importedIntake: true, importedIntakeAt: true } });
  const intake = (c?.importedIntake ?? []) as { question: string; answer: string }[];
  if (intake.length === 0) return null;
  const half = Math.ceil(intake.length / 2);
  return (
    <section className="panel pad">
      <h3>Intake details</h3>
      <p className="muted">From the client intake form spreadsheet{c?.importedIntakeAt ? `, imported ${fmtDate(c.importedIntakeAt)}` : ""}.</p>
      <div className="answers-tables">
        {[intake.slice(0, half), intake.slice(half)].map((part, n) => (
          <table key={n} className="wrap answers-table">
            <thead><tr><th>Question</th><th>Answer</th></tr></thead>
            <tbody>{part.map((a, i) => <tr key={i}><td>{a.question}</td><td>{a.answer}</td></tr>)}</tbody>
          </table>
        ))}
      </div>
    </section>
  );
}

/** Onboarding progress, agreement and questionnaire answers for staff. */
export async function OnboardingSection({ clientId, role }: { clientId: string; role: Role }) {
  const o = await db.onboarding.findUnique({ where: { clientId }, include: { client: true } });
  if (!can(role, "onboarding.view")) return null;
  const owner = can(role, "discounts.apply");
  if (!o) {
    const c = await db.client.findUnique({ where: { id: clientId }, select: { type: true, endedAt: true } });
    if (!owner || !c || c.endedAt) return null;
    return (
      <section className="panel pad">
        <h3>Onboarding</h3>
        <p className="muted">This client isn't in the onboarding pipeline. If they were signed up outside the portal (DocuSign and Stripe by hand), or they're an ACE client added to a slot, add them: they start at "Not started", nothing is sent to them, and you mark each step done as it happens.</p>
        <AddToPipelineButton clientId={clientId} />
      </section>
    );
  }
  const step = nextStep(o, o.client.type);
  const intake = (o.intake ?? []) as { question: string; answer: string }[];
  return (
    <section className="panel pad">
      <h3>Onboarding</h3>
      <p>
        {step === "done" ? <>Done.</> : o.addedManually && !o.clientStartedAt ? <><strong>Not started.</strong> Next step: {stepLabel(step, o.onboardingFeeCents === 0)}.</> : <>Current step: {stepLabel(step, o.onboardingFeeCents === 0)}.</>}
        {o.callStatus === "booked" && o.callStartsAt ? <> · Onboarding call: <strong>{fmtDateTime(o.callStartsAt)}</strong> (GHL calendar)</>
          : o.callStatus === "cancelled" ? <> · <span className="badge AT_RISK">Onboarding call cancelled</span> needs rebooking</>
          : o.callBookedAt ? <> · Call booked (confirmed by the client {fmtDate(o.callBookedAt)})</> : null}
        {o.signedAt && <> · Agreement signed {fmtDate(o.signedAt)} by {o.signerName}{o.countersignedAt ? ", countersigned" : ", awaiting countersignature"}{can(role, "ace.manage") && <> (<a href={`/contracts/${o.id}`}>view</a>{o.countersignedAt && <> · <a href={`/contracts/${o.id}/pdf`}>download PDF</a></>})</>}</>}
        {o.callHeldAt && (o.quickbooksDoneKind === "LEGACY" ? <> · Call booked {fmtDate(o.callHeldAt)}</> : <> · Call confirmed {fmtDate(o.callHeldAt)}</>)}
        {o.noShowCount > 0 && <> · Missed the call {o.noShowCount === 1 ? "once" : `${o.noShowCount} times`}</>}
        {o.quickbooksDoneAt ? <> · QuickBooks invite {o.quickbooksDoneKind === "SKIPPED" ? "skipped" : o.quickbooksDoneKind === "LEGACY" ? (o.quickbooksInviteEmailedAt ? `requested ${fmtDate(o.quickbooksInviteEmailedAt)}, waiting for the client; once you accept it in QuickBooks, click "Invite accepted" below` : "not requested yet (onboarded before this step)") : `accepted ${fmtDate(o.quickbooksDoneAt)}`}</> : o.quickbooksInviteSentAt ? <> · QuickBooks invite: client says it's sent, waiting for us to accept it</> : o.quickbooksInviteEmailedAt ? <> · QuickBooks invite: asked, waiting for the client</> : null}
        {o.feePaidAt && <> · Onboarding fee paid {fmtDate(o.feePaidAt)}</>}
        {o.quickbooks && <> · QuickBooks: {o.quickbooks}</>}
      </p>
      {can(role, "onboarding.confirm") && step === "held" && (
        <div>
          <p className="muted">Did the onboarding call take place? If the client didn't show or the call didn't go through, "No show" emails and texts them a link to reschedule right away.</p>
          <ConfirmButton onboardingId={o.id} kind="held" />
          <ConfirmButton onboardingId={o.id} kind="noshow" />
        </div>
      )}
      {can(role, "onboarding.confirm") && step === "call" && !o.callHeldById && (
        <div>
          <p className="muted">Was a call scheduled that didn't go through (including one booked outside the portal)? "No show" emails and texts the client a link to reschedule right away.</p>
          <ConfirmButton onboardingId={o.id} kind="noshow" />
        </div>
      )}
      {o.completedAt && !o.callHeldById && can(role, "onboarding.confirm") && (
        <div>
          <p className="muted">Nobody has confirmed through the portal that this client's onboarding call took place. If it did, record it. If it didn't go through, "No show" reopens their onboarding and emails and texts them a link to reschedule right away.</p>
          <ConfirmButton onboardingId={o.id} kind="heldlate" />
          <ConfirmButton onboardingId={o.id} kind="noshow" />
        </div>
      )}
      {o.quickbooksDoneKind === "LEGACY" && can(role, "onboarding.confirm") && (
        <div>
          <ConfirmButton onboardingId={o.id} kind="accepted" />
          <ConfirmButton onboardingId={o.id} kind="skipped" />
        </div>
      )}
      {owner && step !== "done" && step !== "held" && step !== "quickbooks" && (
        <div>
          <p className="muted">{o.addedManually ? "Added by hand. " : ""}Handled outside the portal? Mark the current step done.</p>
          <MarkStepDoneButton onboardingId={o.id} stepLabel={stepLabel(step, o.onboardingFeeCents === 0)} />
        </div>
      )}
      {intake.length > 0 && (
        <div>
          <h4>Intake form answers{o.intakeAt ? ` (submitted ${fmtDate(o.intakeAt)})` : ""}</h4>
          <div className="answers-tables">
            {[intake.slice(0, Math.ceil(intake.length / 2)), intake.slice(Math.ceil(intake.length / 2))].map((part, n) => (
              <table key={n} className="wrap answers-table">
                <thead><tr><th>Question</th><th>Answer</th></tr></thead>
                <tbody>
                  {part.map((a, i) => (
                    <tr key={i}><td>{a.question}</td><td>{a.answer || <span className="muted">—</span>}</td></tr>
                  ))}
                </tbody>
              </table>
            ))}
          </div>
          {can(role, "onboarding.manage") && <SendIntakeButton onboardingId={o.id} />}
        </div>
      )}
    </section>
  );
}
