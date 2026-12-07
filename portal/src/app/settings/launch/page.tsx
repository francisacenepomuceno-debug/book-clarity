import { requirePermission } from "@/auth/permissions";
import { launchStatus, receiptsStatus } from "@/settings/launch";
import { fmtDate } from "@/lib/format";
import { PortalHeader } from "@/app/PortalHeader";
import { CardFeeForm, CheckToggle, HistoryForm, NoticesSwitch, PackageMatchForm, ReceiptsForm } from "./Forms";

export const dynamic = "force-dynamic";
// Loading invoice history can take a few minutes on Vercel.
export const maxDuration = 300;

export default async function LaunchPage() {
  const viewer = await requirePermission("settings.manage");
  const s = await launchStatus();
  const rc = await receiptsStatus();
  const autoDone = s.automatic.filter((a) => a.ok).length;
  const manualDone = s.manual.filter((m) => m.done).length;
  return (
    <>
      <PortalHeader role={viewer.role} viewerName={viewer.name} />
      <main>
        <p><a href="/">← Dashboard</a></p>
        <h2>Launch</h2>
        <p className="muted">Follow "Go-live" in the deploy guide. Client notices stay off until you turn them on here, and the switch checks what it depends on first. The 3% card fee is automatic.</p>

        <div className="two-col">
          <section className="panel pad">
            <h3>Client notices: {s.noticesOn ? <span className="s-CURRENT">on</span> : <span className="s-PAST_DUE">off</span>}</h3>
            <p className="muted">Payment reminders, onboarding links, ACE notices and staff alerts by email and text through GHL. While off, nothing is sent; it's recorded as skipped and isn't sent later. Onboarding links can still be copied from the Onboarding page.</p>
            <NoticesSwitch on={s.noticesOn} />
          </section>
          <section className="panel pad">
            <h3>3% credit-card and Link fee: <span className="s-CURRENT">automatic</span></h3>
            <p className="muted">Added by the portal to every monthly invoice paid by credit card or through Stripe Link (not debit card or bank), including the onboarding payment, outside the states listed here. Link doesn't say what funds it, so every Link payment carries the fee. Some states restrict card surcharges: list them under "States with no fee". Set the rate to 0 to stop charging it.</p>
            <CardFeeForm ratePercent={s.cardFee.rateBasisPoints / 100} states={s.cardFee.excludedStates.join(", ")} />
          </section>
        </div>

        <section className="panel pad">
          <h3>Invoice history</h3>
          <p className="muted">Copies your past Stripe invoices into the portal so Reports and "collected" totals have history. It only reads from Stripe, never changes it, and is safe to run again. Copied invoices never trigger reminders or suspension, and never earn commission (months already paid are set by the commission import).</p>
          <HistoryForm />
        </section>

        <section className="panel pad">
          <h3>Payment receipts in Google Drive: {rc.configured ? <span className="s-CURRENT">connected</span> : <span className="s-PAST_DUE">not connected</span>}</h3>
          <p className="muted">Every payment gets a receipt: emailed to the client (payments from now on) and filed as a PDF in that client's own folder in the "Client Receipts" Drive folder. ACE batch payments get one too: emailed to ACE's billing contact, and filed in an "ACE" folder. {rc.filed} filed, {rc.waiting} waiting. Receipts that miss Drive are retried every day. This button also makes receipts for past payments (filed to Drive only, never emailed).</p>
          {rc.errors.length > 0 && <ul className="plain">{rc.errors.map((e, i) => <li key={i} className="form-error">{e.client}: {e.error}</li>)}</ul>}
          <ReceiptsForm />
        </section>

        <section className="panel pad">
          <h3>Clients with no package</h3>
          <p className="muted">Former clients copied from Stripe have no package, so Reports group them under "Package not set". This looks at the Stripe subscription each one had and finds the matching package. Press the first button to see the list without changing anything; press the second to set the packages that matched. Anything that doesn't match is left for you to set by hand.</p>
          <PackageMatchForm />
        </section>

        <section className="panel pad">
          <h3>Checked automatically ({autoDone} of {s.automatic.length})</h3>
          <ul className="plain checklist">
            {s.automatic.map((a) => (
              <li key={a.key}><span className={a.ok ? "s-CURRENT" : "s-PAST_DUE"}>{a.ok ? "✓" : "✗"}</span> {a.label}{a.detail && <span className="muted"> · {a.detail}</span>}</li>
            ))}
          </ul>
        </section>
        <section className="panel pad">
          <h3>Confirm by hand ({manualDone} of {s.manual.length})</h3>
          <ul className="plain checklist">
            {s.manual.map((m) => (
              <li key={m.key}>
                <span className={m.done ? "s-CURRENT" : "muted"}>{m.done ? "✓" : "○"}</span> {m.label}
                {m.done && m.at && <span className="muted"> · {m.by}, {fmtDate(new Date(m.at))}</span>}{" "}
                <CheckToggle k={m.key} done={m.done} />
              </li>
            ))}
          </ul>
        </section>
      </main>
    </>
  );
}
