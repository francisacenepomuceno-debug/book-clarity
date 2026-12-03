import { db } from "@/lib/db";
import { nextStep } from "@/domain/onboarding";
import { onboardingLink } from "@/onboarding/start";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";

/**
 * Emails the client their intake-form link the moment the intake becomes their next step (agreement signed, and the
 * fee paid or submitted where one is due). Sent once per onboarding; safe to call from every place that can unlock it.
 */
export async function sendIntakeEmailIfNext(onboardingId: string): Promise<void> {
  try {
    const o = await db.onboarding.findUnique({ where: { id: onboardingId }, include: { client: true } });
    if (!o || o.client.endedAt || nextStep(o, o.client.type) !== "intake") return;
    const t = templates.onboardingIntake({ name: o.client.name, url: onboardingLink(o.id) });
    await sendNotice({ key: `onboarding-intake:${o.id}`, kind: "onboarding-intake", clientId: o.clientId, to: { name: o.client.name, email: o.client.email, phone: o.client.phone, ghlContactId: o.client.ghlContactId }, email: t, sms: t.sms });
  } catch {
    // A failed courtesy email must never break signing or payment.
  }
}
