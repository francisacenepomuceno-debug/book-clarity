"use client";

import { useActionState, useState } from "react";
import { isShown, type IntakeQuestion } from "@/domain/intake";
import { SignaturePad, SignMethod } from "@/app/SignaturePad";
import { callBookedAction, quickbooksSentAction, detailsAction, intakeAction, packageAction, signAction, type StepResult } from "./actions";

const Err = ({ s }: { s: StepResult }) => (s.error ? <p className="form-error">{s.error}</p> : null);

export function PackageStep(p: { token: string; packages: { id: string; name: string; monthly: string; fee: string }[] }) {
  const [s, action, pending] = useActionState(packageAction, {});
  return (
    <form action={action}>
      <input type="hidden" name="token" value={p.token} />
      {p.packages.map((k) => (
        <label key={k.id} className="paybtn" style={{ cursor: "pointer" }}>
          <span><input type="radio" name="packageId" value={k.id} required /> <strong>{k.name}</strong></span>
          <span>{k.monthly}/month · onboarding fee {k.fee}</span>
        </label>
      ))}
      <button disabled={pending}>Continue</button>
      <Err s={s} />
    </form>
  );
}

const DETAIL_FIELDS: [string, string, boolean][] = [
  ["business", "Business name (as it should appear on your agreement)", true],
  ["firstName", "Your first name", true],
  ["signerName", "Your full name (the person signing)", true],
  ["phone", "Phone number", true],
  ["address1", "Address line 1", true],
  ["address2", "Address line 2", false],
  ["city", "City", true],
  ["state", "State", true],
  ["zip", "Zip / postal code", true],
];

export function DetailsStep(p: { token: string; initial: Record<string, string> }) {
  const [s, action, pending] = useActionState(detailsAction, {});
  return (
    <form action={action} className="stack">
      <input type="hidden" name="token" value={p.token} />
      {DETAIL_FIELDS.map(([k, label, req]) => (
        <label key={k}>{label}<input name={k} defaultValue={p.initial[k] ?? ""} required={req} /></label>
      ))}
      <button disabled={pending}>Continue to your agreement</button>
      <Err s={s} />
    </form>
  );
}

export function SignStep(p: { ace?: boolean; token: string; signerName: string; quickbooksOptions: string[]; today: string }) {
  const [s, action, pending] = useActionState(signAction, {});
  return (
    <form action={action} className="stack">
      <input type="hidden" name="token" value={p.token} />
      <label className="check"><input type="checkbox" name="confirmDetails" /> I can confirm the details above are correct.</label>
      <label className="check"><input type="checkbox" name="agreeAutopay" /> {p.ace ? "I agree to the terms above. Nothing is charged to me now." : "I agree to the terms above, including automatic monthly payments."}</label>
      {p.quickbooksOptions.length > 0 && (
        <fieldset>
          <legend>QuickBooks</legend>
          {p.quickbooksOptions.map((o, i) => (
            <label key={i} className="check"><input type="radio" name="quickbooks" value={i} required /> {o}</label>
          ))}
        </fieldset>
      )}
      <SignMethod>
        {(mode) =>
          mode === "draw" ? (
            <SignaturePad name="signatureImage" label={`Signature of ${p.signerName}`} />
          ) : (
            <label>Type your full name to sign ({p.signerName})<input name="signerName" required autoComplete="off" /></label>
          )
        }
      </SignMethod>
      <p className="sign-date"><strong>Date:</strong> {p.today} <span className="muted">(added automatically when you sign)</span></p>
      <p className="muted">By signing and clicking Sign agreement, you are signing this agreement electronically. We record the date, time and your IP address.</p>
      <button disabled={pending}>Sign agreement</button>
      <Err s={s} />
    </form>
  );
}

export function IntakeStep(p: { token: string; questions: IntakeQuestion[] }) {
  const [s, action, pending] = useActionState(intakeAction, {});
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const set = (k: string, v: string) => setAnswers((a) => ({ ...a, [k]: v }));
  return (
    <form action={action} className="stack">
      <input type="hidden" name="token" value={p.token} />
      {p.questions.map((q, i) => {
        if (!isShown(p.questions, i, answers)) return null;
        if (q.kind === "heading") return <h3 key={i} style={{ margin: "10px 0 0" }}>{q.label}</h3>;
        if (q.kind === "note") return <p key={i} className="muted" style={{ margin: 0 }}>{q.label}</p>;
        const name = `q${i}`;
        const label = <span>{q.label}{q.required && <span aria-hidden="true"> *</span>}</span>;
        if (q.kind === "yesno" || (q.kind === "choice" && q.options.length <= 2)) {
          const opts = q.kind === "yesno" ? ["YES", "NO"] : q.options;
          return (
            <fieldset key={i}>
              <legend>{label}</legend>
              {opts.map((o) => (
                <label key={o} className="check">
                  <input type="radio" name={name} value={o} required={q.required} onChange={() => set(name, o)} /> {q.kind === "yesno" ? (o === "YES" ? "Yes" : "No") : o}
                </label>
              ))}
            </fieldset>
          );
        }
        return (
          <label key={i}>
            {label}
            {q.kind === "long" ? (
              <textarea name={name} rows={3} required={q.required} onChange={(e) => set(name, e.target.value)} />
            ) : q.kind === "choice" ? (
              <select name={name} defaultValue="" required={q.required} onChange={(e) => set(name, e.target.value)}>
                <option value="">Select an option</option>
                {q.options.map((o) => <option key={o}>{o}</option>)}
              </select>
            ) : (
              <input name={name} inputMode={q.kind === "number" ? "decimal" : undefined} required={q.required} onChange={(e) => set(name, e.target.value)} />
            )}
          </label>
        );
      })}
      <p className="muted" style={{ margin: 0 }}>* required</p>
      <button disabled={pending}>Continue</button>
      <Err s={s} />
    </form>
  );
}

export function CallStep(p: { token: string; calendarUrl: string }) {
  const [s, action, pending] = useActionState(callBookedAction, {});
  return (
    <form action={action} className="stack">
      <input type="hidden" name="token" value={p.token} />
      {p.calendarUrl ? (
        <p><a className="paybtn" href={p.calendarUrl} target="_blank" rel="noreferrer"><strong>Book your onboarding call</strong><span>Opens our calendar in a new tab</span></a></p>
      ) : (
        <p>Our team will reach out to schedule your onboarding call with Alex, Rochelle or Henry.</p>
      )}
      <button disabled={pending}>{p.calendarUrl ? "I've booked my call" : "Finish"}</button>
      <Err s={s} />
    </form>
  );
}

/** After the call is booked: when it is, and the QuickBooks invite (the team confirms the call; we accept the invite). */
export function AfterCallStep(p: { token: string; callAt: string | null; qbEmail: string | null; inviteSent: boolean; qbDone: boolean }) {
  const [s, action, pending] = useActionState(quickbooksSentAction, {});
  return (
    <div className="stack">
      <p>Your onboarding call is booked{p.callAt ? <> for <strong>{p.callAt}</strong></> : null}. We'll send you reminders before it.</p>
      {p.qbDone ? (
        <p>Thank you, we have your QuickBooks invite.</p>
      ) : p.qbEmail ? (
        <form action={action} className="stack">
          <input type="hidden" name="token" value={p.token} />
          <p>One more thing before the call: please invite Book Clarity to your QuickBooks Online as your accountant. In QuickBooks go to <strong>Settings &rarr; Manage users &rarr; Accountant</strong> tab and send an invite to <strong>{p.qbEmail}</strong>.</p>
          {p.inviteSent || s.ok ? <p className="form-ok">Thank you! We'll accept your invite shortly.</p> : <button disabled={pending}>I've sent the invite</button>}
          <Err s={s} />
        </form>
      ) : (
        <p>Our team will be in touch about access to your QuickBooks.</p>
      )}
    </div>
  );
}
