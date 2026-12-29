/**
 * Offboarding: what happens after a client asks to cancel. Step 1 is the request itself (the day they asked, and
 * whether they get a refund); then five stages, each a checklist. Pure: no database here.
 */

export const REFUND_CHOICES = ["REFUND", "NO_REFUND"] as const;
export type RefundChoice = (typeof REFUND_CHOICES)[number];
export const REFUND_LABEL: Record<RefundChoice, string> = { REFUND: "With refund", NO_REFUND: "No refund" };

export type StageKey = "terms" | "team" | "books" | "handoff" | "closeout";
export type Stage = { key: StageKey; label: string; items: { key: string; label: string }[] };

export const STAGES: Stage[] = [
  {
    key: "terms",
    label: "Confirm the terms",
    items: [
      { key: "notice", label: "Termination notice in writing" },
      { key: "dates", label: "Last service date and last month to close confirmed with client" },
    ],
  },
  {
    key: "team",
    label: "Tell the team",
    items: [
      { key: "notified", label: "AP, AR, and close owners notified" },
      { key: "manager", label: "Bookkeeping Manager owns the offboarding" },
      { key: "openwork", label: "Open work listed (unpaid bills, open invoices, uncategorized transactions, pending questions)" },
    ],
  },
  {
    key: "books",
    label: "Finish the books",
    items: [
      { key: "reconciled", label: "All bank and credit card accounts reconciled through the final month" },
      { key: "apar", label: "AP and AR reviewed" },
      { key: "balance", label: "Balance sheet reviewed" },
      { key: "unresolved", label: "Unresolved items documented" },
    ],
  },
  {
    key: "handoff",
    label: "Send the handoff package to the client",
    items: [
      { key: "financials", label: "P&L, balance sheet, trial balance, and general ledger" },
      { key: "aging", label: "AP and AR aging" },
      { key: "reconciliations", label: "Reconciliation reports" },
      { key: "notes", label: "Notes on recurring entries, bank rules, deadlines, and open items" },
    ],
  },
  {
    key: "closeout",
    label: "Close out",
    items: [
      { key: "letter", label: "Closing letter sent (end date, items delivered, open items, what we're no longer responsible for)" },
      { key: "confirmed", label: "Client confirmed receipt of everything" },
      { key: "access", label: "Team access removed from QBO, Bill.com, payroll, bank logins, email, and shared drives" },
      { key: "passwords", label: "Client reminded to change shared passwords" },
      { key: "archive", label: "Our copy of the files archived" },
      { key: "doublehq", label: "Client and recurring tasks closed in Double HQ - account archived." },
    ],
  },
];

export const itemId = (stage: StageKey, item: string) => `${stage}.${item}`;
export const ALL_ITEM_IDS: string[] = STAGES.flatMap((s) => s.items.map((i) => itemId(s.key, i.key)));
export const isItemId = (id: string) => ALL_ITEM_IDS.includes(id);

/** Ticked items: item id -> when and by whom. */
export type Checks = Record<string, { at: string; by: string | null }>;

/** Reads the stored JSON, keeping only items that exist. */
export function parseChecks(raw: unknown): Checks {
  const out: Checks = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isItemId(k) || !v || typeof v !== "object") continue;
    const at = (v as { at?: unknown }).at;
    const by = (v as { by?: unknown }).by;
    if (typeof at === "string") out[k] = { at, by: typeof by === "string" ? by : null };
  }
  return out;
}

export type CurrentStage = StageKey | "done";

/** The first stage with an item still to do, or "done". */
export function currentStage(checks: Checks): CurrentStage {
  for (const s of STAGES) if (s.items.some((i) => !checks[itemId(s.key, i.key)])) return s.key;
  return "done";
}

export const stageLabel = (s: CurrentStage) => (s === "done" ? "Done" : STAGES.find((x) => x.key === s)!.label);

/** Per stage: how many items are ticked, and whether it is done, current or still ahead. */
export function progress(checks: Checks): { stage: StageKey; label: string; done: number; total: number; state: "done" | "current" | "todo" }[] {
  const cur = currentStage(checks);
  return STAGES.map((s) => {
    const done = s.items.filter((i) => checks[itemId(s.key, i.key)]).length;
    return { stage: s.key, label: s.label, done, total: s.items.length, state: done === s.items.length ? "done" : s.key === cur ? "current" : "todo" };
  });
}

export const allDone = (checks: Checks) => currentStage(checks) === "done";
