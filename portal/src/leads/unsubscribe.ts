import { db } from "@/lib/db";
import { signLink, verifyLink } from "@/lib/links";
import { baseUrl } from "@/notify/payments";

const PURPOSE = "lead-unsubscribe";

/** The link at the bottom of every bulk lead email. Signed, so it can't be guessed for another lead. */
export const unsubscribeUrl = (leadId: string) => `${baseUrl()}/unsubscribe/${signLink(PURPOSE, leadId)}`;

/** The lead a link belongs to (null if the link is not valid or the lead is gone). */
export async function leadForUnsubscribeToken(token: string) {
  const id = verifyLink(PURPOSE, token);
  return id ? db.lead.findUnique({ where: { id }, select: { id: true, contactName: true, email: true, unsubscribedAt: true } }) : null;
}

/** Stops bulk email to this lead. Safe to open twice; leaves a note on the lead for the team. */
export async function unsubscribeLead(token: string): Promise<"done" | "already" | "invalid"> {
  const lead = await leadForUnsubscribeToken(token);
  if (!lead) return "invalid";
  const claimed = await db.lead.updateMany({ where: { id: lead.id, unsubscribedAt: null }, data: { unsubscribedAt: new Date() } });
  if (claimed.count === 0) return "already";
  await db.leadEvent.create({ data: { leadId: lead.id, kind: "NOTE", text: "Unsubscribed from bulk email (their own link). No more bulk email to them." } });
  return "done";
}
