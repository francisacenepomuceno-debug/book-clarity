import { partnerForToken } from "@/leads/partners";
import { ReferForm } from "./ReferForm";

export const dynamic = "force-dynamic";

/** Public: a partner's private link for sending Book Clarity a lead. */
export default async function ReferPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const partner = await partnerForToken(token);
  return (
    <main className="auth" style={{ display: "grid", placeItems: "center", minHeight: "70vh" }}>
      {partner ? (
        <div>
          <h2>Refer someone to Book Clarity</h2>
          <p className="muted">Know a business owner who needs bookkeeping? Tell us about them, and we will reach out. Referred by {partner.name}.</p>
          <ReferForm token={token} partnerName={partner.name} />
        </div>
      ) : (
        <p>This referral link isn't valid. Please contact Book Clarity.</p>
      )}
    </main>
  );
}
