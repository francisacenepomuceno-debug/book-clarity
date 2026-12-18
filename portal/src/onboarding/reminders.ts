import { db } from "@/lib/db";
import { nextStep, stepLabel } from "@/domain/onboarding";
import { onboardingLink } from "@/onboarding/start";
import { getCountersigner } from "@/settings/onboarding";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { baseUrl } from "@/notify/payments";
import { runQuickbooksReminders } from "@/onboarding/quickbooks";

const DAY_MS = 86400_000;
export const NUDGE_AFTER_DAYS = 3;
export const COUNTERSIGN_REMINDER_DAYS = 2;
/** Intake form: first reminder 1 day after the first intake email, then every 3 days until the client finishes it. */
export const INTAKE_FIRST_REMINDER_DAYS = 1;
export const INTAKE_REPEAT_DAYS = 3;
/** The job runs once a day, so a reminder that falls due a few hours early goes out now rather than a day late. */
const GRACE_MS = 4 * 3600_000;

/** Pure: which intake reminder (1, 2, 3 …) is due, given how long ago the first intake email went out; 0 if none yet. */
export function intakeReminderDue(elapsedMs: number): number {
  const first = INTAKE_FIRST_REMINDER_DAYS * DAY_MS - GRACE_MS;
  if (elapsedMs < first) return 0;
  return 1 + Math.floor((elapsedMs - first) / (INTAKE_REPEAT_DAYS * DAY_MS));
}

/** Daily: nudge clients with no onboarding progress for 3 days (once per step); remind the countersigner after 2 days. */
export async function runOnboardingReminders(now: Date = new Date()): Promise<{ nudges: number; countersignReminders: number; intakeReminders: number; quickbooksReminders: number }> {
  let nudges = 0;
  let countersignReminders = 0;
  let intakeReminders = 0;
  const stuck = await db.onboarding.findMany({
    where: { completedAt: null, lastProgressAt: { lte: new Date(now.getTime() - NUDGE_AFTER_DAYS * DAY_MS) }, client: { endedAt: null } },
    include: { client: true },
  });
  for (const o of stuck) {
    const step = nextStep(o, o.client.type);
    if (step === "done" || step === "intake" || step === "held" || step === "quickbooks") continue; // intake and the QuickBooks invite have their own reminder schedules; "held" waits on us
    const t = templates.onboardingNudge({ name: o.client.name, step: stepLabel(step, o.onboardingFeeCents === 0).toLowerCase(), url: onboardingLink(o.id) });
    const r = await sendNotice({ key: `onboarding-nudge:${o.id}:${step}`, kind: "onboarding-nudge", clientId: o.clientId, to: { name: o.client.name, email: o.client.email, phone: o.client.phone, ghlContactId: o.client.ghlContactId }, email: t, sms: t.sms });
    if (r === "SENT") nudges++;
  }

  const atIntake = await db.onboarding.findMany({ where: { completedAt: null, intakeAt: null, signedAt: { not: null }, client: { endedAt: null } }, include: { client: true } });
  for (const o of atIntake) {
    if (nextStep(o, o.client.type) !== "intake") continue;
    const first = await db.notification.findUnique({ where: { key: `onboarding-intake:${o.id}` } });
    const anchor = first?.status === "SENT" && first.sentAt ? first.sentAt : o.lastProgressAt;
    const n = intakeReminderDue(now.getTime() - anchor.getTime());
    if (n < 1) continue;
    const t = templates.onboardingIntakeReminder({ name: o.client.name, url: onboardingLink(o.id) });
    const r = await sendNotice({ key: `onboarding-intake-reminder:${o.id}:${n}`, kind: "onboarding-intake-reminder", clientId: o.clientId, to: { name: o.client.name, email: o.client.email, phone: o.client.phone, ghlContactId: o.client.ghlContactId }, email: t, sms: t.sms });
    if (r === "SENT") intakeReminders++;
  }

  const waiting = await db.onboarding.findMany({
    where: { countersignedAt: null, signedAt: { lte: new Date(now.getTime() - COUNTERSIGN_REMINDER_DAYS * DAY_MS) }, client: { endedAt: null } },
    include: { client: { include: { package: true } } },
  });
  const signer = waiting.length ? await getCountersigner() : null;
  for (const o of signer ? waiting : []) {
    const t = templates.countersignRequest({ name: signer!.name, clientName: o.client.name, packageName: o.client.package?.name ?? "package", url: `${baseUrl()}/contracts/${o.id}` });
    const r = await sendNotice({ key: `countersign-reminder:${o.id}:${signer!.id}`, kind: "countersign-reminder", to: { name: signer!.name, email: signer!.email }, email: { ...t, subject: `Reminder: ${o.client.name}'s agreement is waiting for your countersignature` } });
    if (r === "SENT") countersignReminders++;
  }
  const quickbooksReminders = await runQuickbooksReminders(now);
  return { nudges, countersignReminders, intakeReminders, quickbooksReminders };
}
