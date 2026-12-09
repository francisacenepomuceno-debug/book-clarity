import { dndBlock } from "@/notify/dnd";
import { fmtDate } from "@/lib/format";

/** Shown when GHL has refused this client's messages because Do Not Disturb is on, so payment reminders aren't reaching them. */
export async function DndWarning({ clientId }: { clientId: string }) {
  const b = await dndBlock(clientId);
  if (!b) return null;
  const what = b.channels.join(" and ");
  return (
    <section className="panel pad">
      <h3 className="warn-text">Messages are being blocked ({what})</h3>
      <p>
        GoHighLevel refused to send this client {what} messages since {fmtDate(b.since)} because Do Not Disturb is on for their contact. They are not
        getting payment reminders or other notices by {what}. Check why it was turned on (they may have unsubscribed), then, if it is fine to message
        them, turn it off in GHL: open their contact, find DND, turn off {b.channels.length > 1 ? "those channels" : what}, and save. This warning goes away by itself once a message goes through.
      </p>
    </section>
  );
}
