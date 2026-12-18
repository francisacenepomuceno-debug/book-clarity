import { db } from "@/lib/db";
import { fmtDateTime } from "@/lib/format";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { onboardingLink } from "@/onboarding/start";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/**
 * The reminders before an onboarding call. A reminder is due while the call is at most `upTo` away and still more
 * than `after` away: the window keeps one that was missed (a call booked 3 hours ahead) from going out late, and
 * the extra minutes on the short ones cover the job running every 15 minutes (the last one lands 10 to 25 minutes
 * before the call).
 */
export const CALL_REMINDERS = [
  { label: "1w", lead: "in one week", upTo: 7 * DAY, after: 7 * DAY - 12 * HOUR },
  { label: "1d", lead: "tomorrow", upTo: DAY, after: DAY - 6 * HOUR },
  { label: "1h", lead: "in about an hour", upTo: HOUR + 15 * MIN, after: 30 * MIN },
  { label: "10m", lead: "in a few minutes", upTo: 10 * MIN + 15 * MIN, after: 0 },
] as const;

/** Pure: the reminders due for a call starting `untilMs` from now. */
export function dueCallReminders(untilMs: number) {
  return CALL_REMINDERS.filter((r) => untilMs <= r.upTo && untilMs > r.after);
}

/** Every 15 minutes: emails and texts clients their onboarding-call reminders (1 week, 1 day, 1 hour, 10 minutes). */
export async function runCallReminders(now: Date = new Date()): Promise<number> {
  const rows = await db.onboarding.findMany({
    where: { callStatus: "booked", callStartsAt: { gt: now, lte: new Date(now.getTime() + 7 * DAY) }, callHeldAt: null, client: { endedAt: null } },
    include: { client: true },
  });
  let sent = 0;
  for (const o of rows) {
    const start = o.callStartsAt!;
    for (const r of dueCallReminders(start.getTime() - now.getTime())) {
      const t = templates.onboardingCallReminder({ name: o.client.name, when: fmtDateTime(start), lead: r.lead, bookUrl: onboardingLink(o.id) });
      // The call's time is in the key: a rescheduled call gets a fresh set of reminders.
      const res = await sendNotice({ key: `onboarding-call-reminder:${o.id}:${start.getTime()}:${r.label}`, kind: "onboarding-call-reminder", clientId: o.clientId, to: { name: o.client.name, email: o.client.email, phone: o.client.phone, ghlContactId: o.client.ghlContactId }, email: t, sms: t.sms });
      if (res === "SENT") sent++;
    }
  }
  return sent;
}
