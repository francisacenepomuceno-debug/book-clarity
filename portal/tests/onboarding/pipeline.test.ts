import { describe, it, expect } from "vitest";
import { stageOf, stageOfRow, isStuck, progressSegments, summarize, stageNote, filterRows, byLongestWait, waitingForUs, type PipelineRow } from "@/domain/pipeline";

const DAY = 86400_000;
const now = Date.parse("2026-12-10T12:00:00Z");
const ago = (d: number) => new Date(now - d * DAY);
const row = (o: Partial<PipelineRow> = {}): PipelineRow => ({ step: "details", type: "DIRECT", startedAt: ago(10), lastProgressAt: ago(1), completedAt: null, signedAt: null, countersignedAt: null, ...o });

describe("pipeline", () => {
  it("maps steps to stages", () => {
    expect(stageOf("package")).toBe("details");
    expect(stageOf("details")).toBe("details");
    expect(stageOf("contract")).toBe("agreement");
    expect(stageOf("intake")).toBe("questionnaire");
    expect(stageOf("payment")).toBe("payment");
  });
  it("stuck at 3+ days, never when done", () => {
    expect(isStuck(row({ lastProgressAt: ago(2) }), now)).toBe(false);
    expect(isStuck(row({ lastProgressAt: ago(3) }), now)).toBe(true);
    expect(isStuck(row({ step: "done", lastProgressAt: ago(30) }), now)).toBe(false);
  });
  it("progress segments: ACE skips payment, current/stuck marked", () => {
    const d = progressSegments(row({ step: "intake" }), now).map((s) => s.state);
    expect(d).toEqual(["done", "done", "current", "todo", "todo", "todo", "todo"]);
    const a = progressSegments(row({ type: "ACE", step: "call", lastProgressAt: ago(5) }), now);
    expect(a.map((s) => s.stage)).toEqual(["details", "agreement", "questionnaire", "call", "held", "quickbooks"]);
    expect(a[3].state).toBe("stuck");
  });
  it("summarizes counts, oldest, waiting for us and done", () => {
    const rows = [
      row({ step: "contract", lastProgressAt: ago(5) }),
      row({ step: "intake", lastProgressAt: ago(1), signedAt: ago(4) }),
      row({ step: "call", lastProgressAt: ago(0), signedAt: ago(2), countersignedAt: ago(1) }),
      row({ step: "done", startedAt: ago(12), completedAt: ago(2) }),
      row({ step: "done", startedAt: ago(40), completedAt: ago(35) }),
    ];
    const s = summarize(rows, now);
    expect(s.stages.find((x) => x.stage === "agreement")).toMatchObject({ count: 1, oldestDays: 5, stuck: 1 });
    expect(s.waiting).toEqual({ count: 1, oldestDays: 4 });
    expect(s.done).toEqual({ count: 1, avgDays: 10 });
    expect(s.stuck).toBe(1);
  });
  it("a manually added client with nothing started is in Not started, and counted there", () => {
    expect(stageOfRow(row({ notStarted: true }))).toBe("not_started");
    expect(stageOfRow(row({ notStarted: true, step: "done" }))).toBe("done");
    expect(progressSegments(row({ notStarted: true }), now).map((x) => x.state)).toEqual(["todo", "todo", "todo", "todo", "todo", "todo", "todo"]);
    expect(summarize([row({ notStarted: true, lastProgressAt: ago(4) })], now).stages.find((x) => x.stage === "not_started")).toMatchObject({ count: 1, oldestDays: 4, stuck: 1 });
    expect(filterRows([row({ notStarted: true }), row()], { stage: "not_started" }, now)).toHaveLength(1);
  });
  it("notes", () => {
    expect(stageNote({ step: "payment", feeInvoiceId: "in_1", callStatus: null, lastNoticeAt: null }, now)).toBe("invoice emailed, unpaid");
    expect(stageNote({ step: "call", feeInvoiceId: null, callStatus: "cancelled", lastNoticeAt: null }, now)).toBe("call was cancelled");
    expect(stageNote({ step: "intake", feeInvoiceId: null, callStatus: null, lastNoticeAt: ago(2) }, now)).toBe("last email 2 days ago");
    expect(stageNote({ step: "intake", feeInvoiceId: null, callStatus: null, lastNoticeAt: null }, now)).toBeNull();
  });
  it("filters and sorts", () => {
    const a = row({ step: "intake", lastProgressAt: ago(1) });
    const b = row({ step: "contract", type: "ACE", lastProgressAt: ago(6), signedAt: ago(1) });
    const c = row({ step: "done" });
    expect(filterRows([a, b, c], {}, now)).toEqual([a, b]);
    expect(filterRows([a, b, c], { stuck: true }, now)).toEqual([b]);
    expect(filterRows([a, b, c], { type: "ACE" }, now)).toEqual([b]);
    expect(filterRows([a, b, c], { stage: "waiting" }, now)).toEqual([b]);
    expect(filterRows([a, b, c], { stage: "done" }, now)).toEqual([c]);
    expect(byLongestWait([a, b])).toEqual([b, a]);
    expect(waitingForUs(c)).toBe(false);
  });
});
