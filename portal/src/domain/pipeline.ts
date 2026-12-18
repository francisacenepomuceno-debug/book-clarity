import type { OnboardingStep } from "./onboarding";

export type PipelineStage = "not_started" | "details" | "agreement" | "questionnaire" | "payment" | "call" | "held" | "quickbooks" | "done";

/** Days without progress before a client counts as stuck (same as the daily alert). */
export const STUCK_DAYS = 3;
const DAY = 86400_000;

export const PIPELINE_STAGES: { key: Exclude<PipelineStage, "done">; label: string }[] = [
  { key: "not_started", label: "Not started" },
  { key: "details", label: "Details" },
  { key: "agreement", label: "Agreement" },
  { key: "questionnaire", label: "Questionnaire" },
  { key: "payment", label: "Payment" },
  { key: "call", label: "Booking call" },
  { key: "held", label: "Call confirmation" },
  { key: "quickbooks", label: "QuickBooks invite" },
];

export function stageOf(step: OnboardingStep): PipelineStage {
  switch (step) {
    case "package": case "details": return "details";
    case "contract": return "agreement";
    case "intake": return "questionnaire";
    default: return step;
  }
}

/** The stage a row sits in: "Not started" comes before the step-based stages. */
export function stageOfRow(r: { step: OnboardingStep; notStarted?: boolean }): PipelineStage {
  return r.notStarted && r.step !== "done" ? "not_started" : stageOf(r.step);
}

export type PipelineRow = {
  step: OnboardingStep;
  /** Added by staff and nothing has happened yet (the client hasn't started, nothing marked done by hand). */
  notStarted?: boolean;
  type: "DIRECT" | "ACE";
  startedAt: Date;
  lastProgressAt: Date;
  completedAt: Date | null;
  signedAt: Date | null;
  countersignedAt: Date | null;
};

export function daysSince(d: Date, now: number): number {
  return Math.max(0, Math.floor((now - d.getTime()) / DAY));
}

export function isStuck(r: Pick<PipelineRow, "step" | "lastProgressAt">, now: number): boolean {
  return r.step !== "done" && daysSince(r.lastProgressAt, now) >= STUCK_DAYS;
}

/** Signed by the client, not yet countersigned: the ball is with us. */
export function waitingForUs(r: Pick<PipelineRow, "signedAt" | "countersignedAt" | "step">): boolean {
  return !!r.signedAt && !r.countersignedAt && r.step !== "done";
}

export type Segment = "done" | "current" | "stuck" | "todo";

/** One segment per stage the client goes through (ACE skips payment; the package is part of Details). */
export function progressSegments(r: Pick<PipelineRow, "step" | "type" | "lastProgressAt" | "notStarted">, now: number): { stage: PipelineStage; state: Segment }[] {
  const order = PIPELINE_STAGES.map((s) => s.key).filter((k) => k !== "not_started" && (r.type === "DIRECT" || k !== "payment"));
  const cur = stageOfRow(r);
  const at = cur === "done" ? order.length : order.indexOf(cur as never);
  return order.map((stage, i) => ({
    stage,
    state: i < at ? "done" : i === at ? (isStuck(r, now) ? "stuck" : "current") : "todo",
  }));
}

export type StageSummary = { stage: PipelineStage; count: number; oldestDays: number; stuck: number };

export function summarize(rows: PipelineRow[], now: number) {
  const stages: StageSummary[] = PIPELINE_STAGES.map((s) => {
    const inStage = rows.filter((r) => stageOfRow(r) === s.key);
    return {
      stage: s.key,
      count: inStage.length,
      oldestDays: inStage.reduce((m, r) => Math.max(m, daysSince(r.lastProgressAt, now)), 0),
      stuck: inStage.filter((r) => isStuck(r, now)).length,
    };
  });
  const waiting = rows.filter(waitingForUs);
  const recentDone = rows.filter((r) => r.completedAt && now - r.completedAt.getTime() <= 30 * DAY);
  const avgDays = recentDone.length
    ? Math.round(recentDone.reduce((s, r) => s + (r.completedAt!.getTime() - r.startedAt.getTime()) / DAY, 0) / recentDone.length)
    : null;
  return {
    stages,
    waiting: { count: waiting.length, oldestDays: waiting.reduce((m, r) => Math.max(m, daysSince(r.signedAt!, now)), 0) },
    done: { count: recentDone.length, avgDays },
    stuck: rows.filter((r) => isStuck(r, now)).length,
  };
}

export type NoteInput = {
  step: OnboardingStep;
  feeInvoiceId: string | null;
  callStatus: string | null;
  lastNoticeAt: Date | null;
};

/** The short grey note under "days in stage". */
export function stageNote(r: NoteInput, now: number): string | null {
  if (r.step === "payment" && r.feeInvoiceId) return "invoice emailed, unpaid";
  if (r.step === "call" && r.callStatus === "cancelled") return "call was cancelled";
  if (r.lastNoticeAt) {
    const d = daysSince(r.lastNoticeAt, now);
    return `last email ${d === 0 ? "today" : d === 1 ? "1 day ago" : `${d} days ago`}`;
  }
  return null;
}

export type StageFilter = PipelineStage | "waiting";
export function filterRows<T extends PipelineRow>(rows: T[], f: { stage?: string; stuck?: boolean; type?: string }, now: number): T[] {
  let out = rows;
  if (f.stage === "waiting") out = out.filter(waitingForUs);
  else if (f.stage) out = out.filter((r) => stageOfRow(r) === f.stage);
  else out = out.filter((r) => r.step !== "done");
  if (f.stuck) out = out.filter((r) => isStuck(r, now));
  if (f.type === "DIRECT" || f.type === "ACE") out = out.filter((r) => r.type === f.type);
  return out;
}

/** Longest wait first. */
export function byLongestWait<T extends Pick<PipelineRow, "lastProgressAt">>(rows: T[]): T[] {
  return [...rows].sort((a, b) => a.lastProgressAt.getTime() - b.lastProgressAt.getTime());
}
