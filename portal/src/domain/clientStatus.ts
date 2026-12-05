export type ClientType = "DIRECT" | "ACE";

export type ClientStatus =
  | "ONBOARDING"
  /** In the onboarding pipeline, added by staff, nothing has started yet. Display only; never stored. */
  | "NOT_STARTED"
  | "PREPAID_ACE"
  | "CURRENT"
  | "UNPAID"
  | "PAST_DUE"
  | "AT_RISK"
  | "PAUSED"
  | "SUSPENDED"
  | "CONTINUING_AWAITING_PM"
  | "ACE_AWAITING_DECISION"
  | "ENDED";

/** What the portal stores for a client. */
export type StoredClientStatus = Exclude<ClientStatus, "NOT_STARTED">;

export type StatusInput = {
  type: ClientType;
  endedAt: Date | null;
  paused: boolean;
  /** Collection paused by the portal after N days unpaid (Plan 4B). */
  suspended?: boolean;
  onboardingComplete: boolean;
  acePrepaidUntil: Date | null;
  continuingAwaitingPm: boolean;
  /** ACE prepaid time is over, no subscription, and no Continuing/Ending decision recorded yet. */
  aceAwaitingDecision?: boolean;
  latestInvoice: {
    status: "draft" | "open" | "paid" | "uncollectible" | "void";
    firstFailedAt: Date | null;
  } | null;
  now: Date;
};

export const AT_RISK_DAYS = 21;
const DAY_MS = 24 * 3600_000;

/** Precedence follows spec §6 / Plan 1 Task 3. Pure: no I/O. */
export function deriveClientStatus(i: StatusInput): StoredClientStatus {
  if (i.endedAt) return "ENDED";
  if (!i.onboardingComplete) return "ONBOARDING";
  if (i.acePrepaidUntil && i.acePrepaidUntil > i.now) return "PREPAID_ACE";
  // Nothing is billed until someone decides; showing them as Current would look like a paying client.
  if (i.aceAwaitingDecision) return "ACE_AWAITING_DECISION";
  if (i.suspended) return "SUSPENDED";
  if (i.paused) return "PAUSED";
  if (i.continuingAwaitingPm) return "CONTINUING_AWAITING_PM";
  const inv = i.latestInvoice;
  if (inv?.status === "open" || inv?.status === "uncollectible") {
    if (inv.firstFailedAt) {
      const days = (i.now.getTime() - inv.firstFailedAt.getTime()) / DAY_MS;
      return days >= AT_RISK_DAYS ? "AT_RISK" : "PAST_DUE";
    }
    return "UNPAID";
  }
  return "CURRENT";
}

export const STATUS_LABEL: Record<ClientStatus, string> = {
  ONBOARDING: "Onboarding",
  NOT_STARTED: "Not started",
  PREPAID_ACE: "Prepaid by ACE",
  CURRENT: "Current",
  UNPAID: "Unpaid this month",
  PAST_DUE: "Past due",
  AT_RISK: "At risk",
  PAUSED: "Paused",
  SUSPENDED: "Suspended (unpaid)",
  CONTINUING_AWAITING_PM: "Continuing: awaiting payment method",
  ACE_AWAITING_DECISION: "ACE ended: awaiting decision",
  ENDED: "Ended",
};
