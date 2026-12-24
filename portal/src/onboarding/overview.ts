import { db } from "@/lib/db";
import { nextStep, type OnboardingStep } from "@/domain/onboarding";
import { onboardingLink } from "@/onboarding/start";

export type OnboardingRow = {
  onboardingId: string;
  clientId: string;
  name: string;
  /** The contact person, when a company name is set (name is then the company). */
  contactName: string | null;
  email: string | null;
  type: "DIRECT" | "ACE";
  packageName: string | null;
  step: OnboardingStep;
  /** Added by staff; no one has started it yet. */
  notStarted: boolean;
  /** Added by staff for a client signed up outside the portal. */
  addedManually: boolean;
  startedAt: Date;
  lastProgressAt: Date;
  callBookedAt: Date | null;
  callStartsAt: Date | null;
  callStatus: string | null;
  /** QuickBooks invite: we asked the client / the client says they sent it. */
  quickbooksInviteEmailedAt: Date | null;
  quickbooksInviteSentAt: Date | null;
  noShowCount: number;
  signedAt: Date | null;
  countersignedAt: Date | null;
  completedAt: Date | null;
  feeInvoiceId: string | null;
  /** When we last emailed them an onboarding notice (invite, nudge, reminder). */
  lastNoticeAt: Date | null;
  link: string;
  /** Onboarding fee not yet paid or under way (an Owner can still waive it). */
  feeWaivable: boolean;
  /** Never paid, no subscription, not finished: staff can remove it from the pipeline (a test, or a change of mind). */
  removable: boolean;
  /** Finished (Done) but nobody confirmed through the portal that the call took place. */
  callUnconfirmed: boolean;
  feeCents: number | null;
  /** The team member looking after this onboarding (User id), if one was chosen. */
  ownerUserId: string | null;
};

/** Staff view: every onboarding, newest first, with its current step. Ended clients are left out. */
export async function listOnboardings(): Promise<OnboardingRow[]> {
  const rows = await db.onboarding.findMany({
    where: { client: { endedAt: null } },
    include: { client: { include: { package: true } } },
    orderBy: { createdAt: "desc" },
  });
  const notices = await db.notification.findMany({
    where: { clientId: { in: rows.map((o) => o.clientId) }, kind: { startsWith: "onboarding" }, NOT: { kind: { endsWith: "-staff" } }, status: "SENT" },
    select: { clientId: true, sentAt: true },
    orderBy: { sentAt: "desc" },
  });
  const lastNotice = new Map<string, Date>();
  for (const n of notices) if (n.clientId && n.sentAt && !lastNotice.has(n.clientId)) lastNotice.set(n.clientId, n.sentAt);
  return rows.map((o) => ({
    onboardingId: o.id,
    clientId: o.clientId,
    name: o.client.companyName || o.client.name,
    contactName: o.client.companyName ? o.client.name : null,
    email: o.client.email,
    type: o.client.type,
    packageName: o.client.package?.name ?? null,
    step: nextStep(o, o.client.type),
    notStarted: o.addedManually && !o.clientStartedAt && !o.completedAt,
    addedManually: o.addedManually,
    startedAt: o.createdAt,
    lastProgressAt: o.lastProgressAt,
    callBookedAt: o.callBookedAt,
    callStartsAt: o.callStartsAt,
    callStatus: o.callStatus,
    quickbooksInviteEmailedAt: o.quickbooksInviteEmailedAt,
    quickbooksInviteSentAt: o.quickbooksInviteSentAt,
    noShowCount: o.noShowCount,
    signedAt: o.signedAt,
    countersignedAt: o.countersignedAt,
    completedAt: o.completedAt,
    feeInvoiceId: o.feeInvoiceId,
    lastNoticeAt: lastNotice.get(o.clientId) ?? null,
    link: onboardingLink(o.id),
    feeCents: o.onboardingFeeCents,
    ownerUserId: o.ownerUserId,
    callUnconfirmed: !!o.completedAt && !o.callHeldById,
    removable: !o.feePaidAt && !o.stripeSubscriptionId && !o.completedAt,
    feeWaivable: o.client.type === "DIRECT" && !o.feePaidAt && !o.feeSubmittedAt && !o.feeInvoiceId && !o.completedAt && (o.onboardingFeeCents ?? 1) > 0,
  }));
}
