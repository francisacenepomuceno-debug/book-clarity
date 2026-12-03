/** Pure helpers for the receivables, MRR bridge and funnel reports. */

export const AGING_BUCKETS = [
  { key: "current", label: "Not yet due" },
  { key: "d1_7", label: "1 to 7 days late" },
  { key: "d8_30", label: "8 to 30 days late" },
  { key: "d31_60", label: "31 to 60 days late" },
  { key: "d60p", label: "Over 60 days late" },
] as const;
export type AgingKey = (typeof AGING_BUCKETS)[number]["key"];

export function agingBucket(daysLate: number): AgingKey {
  if (daysLate <= 0) return "current";
  if (daysLate <= 7) return "d1_7";
  if (daysLate <= 30) return "d8_30";
  if (daysLate <= 60) return "d31_60";
  return "d60p";
}

export type MrrMove = "new" | "expansion" | "contraction" | "cancelled" | "paused" | "unbilled" | "flat";

/**
 * How one client's monthly recurring revenue moved between the opening and closing month.
 * A client billed before but not now is "cancelled" if they left, "paused" if paused, else "unbilled"
 * (the next bill hasn't gone out yet, or a month was skipped): that is timing, not churn.
 */
export function classifyMrrMove(open: number, close: number, s: { ended: boolean; paused: boolean }): MrrMove {
  if (open <= 0 && close > 0) return "new";
  if (open > 0 && close <= 0) return s.ended ? "cancelled" : s.paused ? "paused" : "unbilled";
  if (close > open) return "expansion";
  if (close < open) return "contraction";
  return "flat";
}

export const pctOf = (part: number, whole: number): number | null => (whole === 0 ? null : Math.round((part / whole) * 1000) / 10);
export const fmtPct = (p: number | null): string => (p === null ? "—" : `${p}%`);
