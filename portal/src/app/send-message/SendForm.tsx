"use client";

import { useActionState, useState } from "react";
import { previewAction, scheduleAction, sendAction, testAction, type PreviewState, type ScheduleState, type SendState, type TestState } from "./actions";

export function SendForm() {
  const [csv, setCsv] = useState("");
  const [preview, previewForm, previewing] = useActionState<PreviewState, FormData>(previewAction, {});
  const [sent, sendForm, sending] = useActionState<SendState, FormData>(sendAction, {});
  const [scheduled, scheduleForm, scheduling] = useActionState<ScheduleState, FormData>(scheduleAction, {});
  const [test, testForm, testing] = useActionState<TestState, FormData>(testAction, {});
  const problems = preview.items?.filter((i) => i.problem).length ?? 0;
  const ready = preview.items?.filter((i) => !i.problem).length ?? 0;
  return (
    <>
      <form action={previewForm} className="panel pad">
        <h3>1. Upload the messages</h3>
        <p className="muted">A CSV with the columns Email, Company (optional), Subject, Email text, Text message (optional) and Button label (optional). A client's own payment link goes in as the button, and into the text wherever it says {"{{update_link}}"}.</p>
        <input type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setCsv(await f.text()); }} />
        <textarea name="csv" value={csv} onChange={(e) => setCsv(e.target.value)} rows={6} placeholder="…or paste the CSV here" style={{ width: "100%", marginTop: 8 }} />
        <button disabled={previewing || !csv.trim()}>Preview (sends nothing)</button>
        {preview.error && <p className="form-error">{preview.error}</p>}
        {preview.parseErrors?.map((e, i) => <p key={i} className="form-error">{e}</p>)}
      </form>

      {preview.items && (
        <section className="panel pad">
          <h3>2. Check every message</h3>
          <p className="muted">{ready} ready, {problems} with a problem. Messages with a problem are skipped.</p>
          <table className="table">
            <thead><tr><th>Line</th><th>Client</th><th>Email</th><th>Text</th><th>Subject and message</th><th>Check</th></tr></thead>
            <tbody>
              {preview.items.map((i) => (
                <tr key={i.line}>
                  <td>{i.line}</td>
                  <td>{i.clientName ?? "-"}<br /><span className="muted">{i.email}</span></td>
                  <td>{i.willEmail ? "Yes" : "No address"}</td>
                  <td>{i.smsText ? (i.willSms ? "Yes" : "No phone on file") : "-"}</td>
                  <td><strong>{i.subject}</strong>{i.button && <> (button: {i.button})</>}<div style={{ whiteSpace: "pre-wrap" }}>{i.emailText}</div>{i.smsText && <div className="muted" style={{ whiteSpace: "pre-wrap" }}>Text: {i.smsText}</div>}</td>
                  <td>{i.problem ? <span className="form-error">{i.problem}</span> : i.note ? <span className="muted">{i.note}</span> : "OK"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <form action={testForm} className="inline-form">
            <input type="hidden" name="csv" value={preview.csv ?? ""} />
            <button className="secondary" disabled={testing}>Send me a test (to my own email only)</button>
            {test.error && <p className="form-error">{test.error}</p>}
            {test.ok && <p className="form-ok">{test.ok}</p>}
          </form>
          <form action={sendForm} className="inline-form">
            <input type="hidden" name="csv" value={preview.csv ?? ""} />
            <label>Batch name<input name="batch" placeholder="jan-2027-prices" required /></label>
            <label><input type="checkbox" name="confirm" value="yes" /> I checked every message above</label>
            <button disabled={sending || ready === 0}>Send {ready} message{ready === 1 ? "" : "s"} through GHL</button>
            {sent.error && <p className="form-error">{sent.error}</p>}
          </form>
          <form action={scheduleForm} className="inline-form">
            <input type="hidden" name="csv" value={preview.csv ?? ""} />
            <h4>Or schedule it</h4>
            <label>Batch name<input name="batch" placeholder="jan-2027-prices" required /></label>
            <label>Date<input type="date" name="date" required /></label>
            <label>Time (Eastern)<input type="time" name="time" defaultValue="09:00" required /></label>
            <label><input type="checkbox" name="confirm" value="yes" /> I checked every message above</label>
            <button disabled={scheduling || ready === 0}>Schedule {ready} message{ready === 1 ? "" : "s"}</button>
            {scheduled.error && <p className="form-error">{scheduled.error}</p>}
            {scheduled.ok && <p className="form-ok">{scheduled.ok}</p>}
          </form>
          <p className="muted">Each client can only be sent a batch once. Re-sending the same batch name skips anyone already sent.</p>
        </section>
      )}

      {sent.outcomes && (
        <section className="panel pad">
          <h3>3. Result</h3>
          <table className="table">
            <thead><tr><th>Line</th><th>Client</th><th>Result</th><th>Note</th></tr></thead>
            <tbody>{sent.outcomes.map((o) => <tr key={o.line}><td>{o.line}</td><td>{o.clientName ?? o.email}</td><td>{o.result}</td><td>{o.detail}</td></tr>)}</tbody>
          </table>
          <p className="muted">Full details are on the Notifications and Messages pages.</p>
        </section>
      )}
    </>
  );
}
