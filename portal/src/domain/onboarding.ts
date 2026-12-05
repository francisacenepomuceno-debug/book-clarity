export type OnboardingStep = "package" | "details" | "contract" | "payment" | "intake" | "call" | "done";

export const STEP_LABEL: Record<OnboardingStep, string> = {
  package: "Choosing a package",
  details: "Entering details",
  contract: "Signing the contract",
  payment: "Paying the onboarding fee",
  intake: "Filling in the questionnaire",
  call: "Booking the onboarding call",
  done: "Done",
};

type Progress = {
  packageId: string | null;
  details: unknown;
  signedAt: Date | null;
  feePaidAt: Date | null;
  /** Payment sent (e.g. a bank payment still clearing): the client may carry on. */
  feeSubmittedAt?: Date | null;
  intakeAt: Date | null;
  callBookedAt: Date | null;
  completedAt: Date | null;
};

/**
 * Pure: the client's next onboarding step. The intake questionnaire comes right after signing (owner, 2026-12-03), then
 * payment. ACE clients skip the package choice and the payment (ACE paid).
 */
export function nextStep(o: Progress, type: "DIRECT" | "ACE"): OnboardingStep {
  if (o.completedAt) return "done";
  if (type === "DIRECT" && !o.packageId) return "package";
  if (o.details == null) return "details";
  if (!o.signedAt) return "contract";
  if (!o.intakeAt) return "intake";
  if (type === "DIRECT" && !o.feePaidAt && !o.feeSubmittedAt) return "payment";
  if (!o.callBookedAt) return "call";
  return "done";
}

/** The step's name for the client and staff; with a waived fee the payment step only sets up autopay. */
export function stepLabel(step: OnboardingStep, feeWaived: boolean): string {
  return step === "payment" && feeWaived ? "Setting up autopay" : STEP_LABEL[step];
}

/** A manually added client nothing has happened to yet is "Not started", whatever step comes next. */
export const NOT_STARTED_LABEL = "Not started";
