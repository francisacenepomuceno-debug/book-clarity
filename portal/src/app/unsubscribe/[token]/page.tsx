import { leadForUnsubscribeToken } from "@/leads/unsubscribe";
import { UnsubscribeForm } from "./Form";

export const dynamic = "force-dynamic";

/** Public: the unsubscribe link in bulk lead emails. Needs a click, so an email scanner opening the link can't unsubscribe anyone. */
export default async function UnsubscribePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const lead = await leadForUnsubscribeToken(token);
  return (
    <main className="auth" style={{ display: "grid", placeItems: "center", minHeight: "70vh" }}>
      {lead ? (
        <div>
          <h2>Unsubscribe from Book Clarity email</h2>
          <p className="muted">{lead.email ? `Stop bulk email to ${lead.email}?` : "Stop bulk email to this address?"}</p>
          <UnsubscribeForm token={token} already={!!lead.unsubscribedAt} />
        </div>
      ) : (
        <p>This unsubscribe link isn't valid. Please reply to the email and we will take you off the list.</p>
      )}
    </main>
  );
}
