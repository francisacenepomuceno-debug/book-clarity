import { verifyLink, linkExpired, EXPIRED_LINK_MESSAGE } from "@/lib/links";
import { db } from "@/lib/db";
import { fmtDate } from "@/lib/format";
import { formatUsd } from "@/lib/money";
import { activeAgreement, continuationOffer, renderOffer } from "@/ace/agreement";
import { ContinueToPaymentForm, SignContinuationForm } from "./Forms";

export const dynamic = "force-dynamic";

const Message = ({ children }: { children: React.ReactNode }) => (
  <main className="auth"><div className="card"><h1>Book Clarity</h1><p>{children}</p></div></main>
);

/** Public page for an ACE client who said yes: review and sign the continuation agreement, then save a payment method. */
export default async function ContinuationAgreementPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const clientId = verifyLink("ace-continue", token);
  const client = clientId ? await db.client.findUnique({ where: { id: clientId } }) : null;
  if (!client || client.type !== "ACE") return <Message>{clientId === null && linkExpired("ace-continue", token) ? EXPIRED_LINK_MESSAGE : "This link isn't valid. Please use the link Book Clarity sent you."}</Message>;
  if (client.stripeSubscriptionId) return <Message>You&apos;re all set: your autopay with Book Clarity is already in place. Thank you!</Message>;
  if (client.continuationDecision !== "CONTINUING" || client.endedAt) return <Message>This link is no longer active. If you&apos;d like to continue with Book Clarity, please contact us.</Message>;
  const offer = await continuationOffer(client.id);
  if ("error" in offer) return <Message>Your agreement isn&apos;t ready yet. Please contact Book Clarity.</Message>;
  if (!client.continuationPackageConfirmedAt) {
    return <Message>Thank you! We&apos;re confirming your package with our team. We&apos;ll email you as soon as your agreement is ready to sign.</Message>;
  }
  const signed = await activeAgreement(client.id, offer);
  const { text } = renderOffer(offer);
  const today = new Date().toLocaleDateString("en-US", { timeZone: process.env.BUSINESS_TZ ?? "America/New_York", dateStyle: "long" });
  return (
    <main className="auth">
      <div className="card wide">
        <h1>Your agreement to continue with Book Clarity</h1>
        <p>
          <strong>{offer.packageName}</strong> · {formatUsd(offer.monthlyCents)}/month · first payment on <strong>{fmtDate(offer.startsOn)}</strong> (the day after your ACE period ends). No onboarding fee.
        </p>
        {signed ? (
          <>
            <p className="form-ok">You signed this agreement on {fmtDate(signed.signedAt)}. One last step: save your payment method.</p>
            <ContinueToPaymentForm token={token} />
          </>
        ) : (
          <>
            <p>Please read your agreement, then sign at the bottom.</p>
            <pre className="contract">{text}</pre>
            <SignContinuationForm token={token} signerName={offer.values.signer_name} today={today} />
          </>
        )}
      </div>
    </main>
  );
}
