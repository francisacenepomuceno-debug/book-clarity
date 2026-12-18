import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { contractPreview, intakeQuestions, loadOnboarding, type Details } from "@/onboarding/steps";
import { renderContract } from "@/domain/contract";
import { getOnboardingSettings } from "@/settings/onboarding";
import { stepLabel, type OnboardingStep } from "@/domain/onboarding";
import { formatUsd } from "@/lib/money";
import { fmtDateTime } from "@/lib/format";
import { AfterCallStep, CallStep, DetailsStep, IntakeStep, PackageStep, SignStep } from "./Steps";
import { PaymentStep } from "./PaymentStep";

export const dynamic = "force-dynamic";

const ORDER: OnboardingStep[] = ["package", "details", "contract", "intake", "payment", "call", "quickbooks"];

function Shell({ children, step, ace, waived }: { children: React.ReactNode; step?: OnboardingStep; ace?: boolean; waived?: boolean }) {
  const steps = ORDER.filter((s) => !(ace && (s === "package" || s === "payment")));
  return (
    <main className="auth">
      <div className="card wide">
        <h1>Welcome to Book Clarity</h1>
        {step && <p className="muted">Step {steps.indexOf(step) + 1} of {steps.length}: {stepLabel(step, !!waived)}</p>}
        {children}
      </div>
    </main>
  );
}

export default async function OnboardPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const l = await loadOnboarding(token);
  if ("error" in l) return <Shell><p>{l.error}</p></Shell>;
  const ace = l.client.type === "ACE";
  const waived = (l.onboarding.onboardingFeeCents ?? l.pkg?.onboardingFeeCents ?? 1) === 0;
  const s = l.step;

  if (s === "package") {
    const packages = await db.package.findMany({ where: { active: true, isCustom: false, stripePriceId: { not: null } }, orderBy: { monthlyPriceCents: "asc" } });
    return (
      <Shell step={s} ace={ace} waived={waived}>
        <p>Choose your bookkeeping package:</p>
        <PackageStep token={token} packages={packages.map((p) => ({ id: p.id, name: p.name, monthly: formatUsd(p.monthlyPriceCents), fee: formatUsd(p.onboardingFeeCents) }))} />
      </Shell>
    );
  }
  if (s === "details") {
    return (
      <Shell step={s} ace={ace} waived={waived}>
        <p>{l.pkg ? <>Package: <strong>{l.pkg.name}</strong>. </> : null}Tell us about your business. These details go on your agreement.</p>
        <DetailsStep token={token} initial={{
              // Staff entered the business separately: prefill it, and the contact as the person signing.
              business: l.client.companyName ?? l.client.name,
              ...(l.client.companyName ? { firstName: l.client.name.split(" ")[0], signerName: l.client.name } : {}),
              phone: l.client.phone ?? "", ...((l.onboarding.details ?? {}) as Partial<Details>) } as Record<string, string>} />
      </Shell>
    );
  }
  if (s === "contract") {
    const p = await contractPreview(l);
    if (!p) return <Shell step={s} ace={ace} waived={waived}><p>Your agreement isn't ready yet. Please contact Book Clarity.</p></Shell>;
    const { text } = renderContract(p.template, p.values);
    return (
      <Shell step={s} ace={ace} waived={waived}>
        <p>Please read your agreement, then sign at the bottom.</p>
        <pre className="contract">{text}</pre>
        <SignStep ace={ace} token={token} signerName={p.values.signer_name} quickbooksOptions={p.quickbooksOptions} today={new Date().toLocaleDateString("en-US", { timeZone: process.env.BUSINESS_TZ ?? "America/New_York", dateStyle: "long" })} />
      </Shell>
    );
  }
  if (s === "payment") {
    return (
      <Shell step={s} ace={ace} waived={waived}>
        <PaymentStep token={token} />
      </Shell>
    );
  }
  if (s === "intake") {
    return (
      <Shell step={s} ace={ace} waived={waived}>
        <p>A few questions so we can prepare for your onboarding call.</p>
        <IntakeStep token={token} questions={await intakeQuestions()} />
      </Shell>
    );
  }
  // The call may already be on Book Clarity's GHL calendar (booked in another tab, or from an earlier visit).
  const { syncOnboardingCalls } = await import("@/onboarding/callSync");
  const synced = await syncOnboardingCalls({ onboardingIds: [l.onboarding.id] }).catch(() => null);
  if (synced?.completed) redirect("/setup-complete?onboarded=1");
  if (synced?.recorded) redirect(`/onboard/${token}`);
  if (s === "held" || s === "quickbooks") {
    const { quickbooksInviteEmail } = await getOnboardingSettings();
    const o = l.onboarding;
    return (
      <Shell step={s === "held" ? "quickbooks" : s} ace={ace} waived={waived}>
        <AfterCallStep
          token={token}
          callAt={o.callStartsAt ? fmtDateTime(o.callStartsAt) : null}
          qbEmail={quickbooksInviteEmail || null}
          inviteSent={!!o.quickbooksInviteSentAt}
          qbDone={!!o.quickbooksDoneAt}
        />
      </Shell>
    );
  }
  return (
    <Shell step={s} ace={ace} waived={waived}>
      <p>Last step: book your onboarding call.</p>
      <CallStep token={token} calendarUrl={(await getOnboardingSettings()).calendarUrl} />
    </Shell>
  );
}
