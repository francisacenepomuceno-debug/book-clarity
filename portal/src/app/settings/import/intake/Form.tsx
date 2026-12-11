"use client";

import { useActionState } from "react";
import { importIntakeAction, type IntakeImportState } from "./actions";

export function IntakeImportForm() {
  const [s, action, pending] = useActionState<IntakeImportState, FormData>(importIntakeAction, {});
  const issues = [...(s.problems ?? []).map((p) => ({ ...p, kind: "Not matched" })), ...(s.skipped ?? []).map((p) => ({ ...p, kind: "Skipped" }))];
  return (
    <>
      <form action={action} className="stack-form" style={{ gap: 10 }}>
        <input type="hidden" name="step" value="preview" />
        <label>CSV file <input type="file" name="file" accept=".csv,text/csv" /></label>
        <details><summary>…or paste the rows</summary><textarea name="csv" rows={8} style={{ width: "100%", fontFamily: "monospace" }} defaultValue={s.csv ?? ""} /></details>
        <button disabled={pending}>Check the file</button>
      </form>
      {s.error && <p className="form-error">{s.error}</p>}
      {s.applied !== undefined && (s.applied > 0
        ? <p className="form-ok">Saved the intake answers for {s.applied} client{s.applied === 1 ? "" : "s"}{s.names?.length ? `: ${s.names.join(", ")}` : ""}. If a client page doesn't show "Intake details", check the Clients list for a second record with the same name or email: the answers went to the record named here.</p>
        : <p className="form-error">Nothing was saved: no row in the file matched a client. See the table below for why.</p>)}
      {s.ready && s.applied === undefined && (
        <p className={s.ready.length > 0 ? "form-ok" : "form-error"}>
          {s.rows === 0
            ? "No client rows were found in this file. Check that it is the intake sheet saved as CSV, or paste the rows below."
            : `Read ${s.rows ?? 0} client row${s.rows === 1 ? "" : "s"} from the file: ${s.ready.length} ready to save, ${(s.problems ?? []).length} not matched, ${(s.skipped ?? []).length} skipped.${s.ready.length > 0 ? " Nothing is saved until you click the Save button below." : ""}`}
        </p>
      )}
      {s.ready && s.applied === undefined && (
        <section className="panel pad">
          <h3>Ready to save ({s.ready.length})</h3>
          {s.ready.length > 0 && (
            <>
              <table>
                <thead><tr><th>Line</th><th>Sheet row</th><th>Goes to client</th><th>Answers</th><th></th></tr></thead>
                <tbody>
                  {s.ready.map((r) => (
                    <tr key={r.clientId}><td>{r.line}</td><td>{r.business}</td><td>{r.clientName}</td><td>{r.answers.length}</td><td>{r.similar && <strong>Similar name or email: check this one</strong>}{r.similar && r.replaces ? " · " : ""}{r.replaces ? <span className="muted">replaces an earlier import</span> : ""}</td></tr>
                  ))}
                </tbody>
              </table>
              <form action={action}>
                <input type="hidden" name="step" value="apply" />
                <input type="hidden" name="csv" value={s.csv} />
                <p className="muted">Check that each sheet row is going to the right client. Nothing changes in onboarding; the answers just appear on the client's page.</p>
                <button disabled={pending}>Save {s.ready.length} client{s.ready.length === 1 ? "" : "s"}' intake answers</button>
              </form>
            </>
          )}
        </section>
      )}
      {issues.length > 0 && (
        <section className="panel pad">
          <h3>Not saved ({issues.length})</h3>
          <table>
            <thead><tr><th>Line</th><th>Sheet row</th><th></th><th>Why</th></tr></thead>
            <tbody>{issues.map((p, i) => <tr key={i}><td>{p.line}</td><td>{p.client}</td><td>{p.kind}</td><td>{p.error}</td></tr>)}</tbody>
          </table>
        </section>
      )}
    </>
  );
}
