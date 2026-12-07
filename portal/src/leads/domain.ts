import type { LeadStage } from "@prisma/client";

/** Pure lead rules (no database). */
export const STAGES: { key: LeadStage; label: string; help: string }[] = [
  { key: "NEW_LEAD", label: "New lead", help: "Just came in. Nobody has reached out yet." },
  { key: "PENDING_INTRO", label: "Pending introduction", help: "Waiting for someone to introduce us." },
  { key: "DISCOVERY", label: "Contacted / discovery", help: "In touch; the discovery call is being set up or done." },
  { key: "PROPOSAL_SENT", label: "Proposal / pricing sent", help: "They have a price. Waiting for a decision." },
  { key: "COMMITTED", label: "Committed", help: "Said yes. Hand off to onboarding." },
  { key: "NURTURE", label: "Nurture", help: "Not now. Gets follow-up until they are ready." },
  { key: "LOST", label: "Lost", help: "Not going to happen. A reason is required." },
];
export const STAGE_LABEL = Object.fromEntries(STAGES.map((s) => [s.key, s.label])) as Record<LeadStage, string>;
/** Stages a lead is actively being worked in. */
export const ACTIVE_STAGES: LeadStage[] = ["NEW_LEAD", "PENDING_INTRO", "DISCOVERY", "PROPOSAL_SENT"];
export const SOURCE_LABEL = { MANUAL: "Added by staff", PARTNER: "Referral partner", BOT: "Lead finder" } as const;

/** "(305) 555-0142", "+1 305 555 0142", "305.555.0142" → "3055550142". Null when it isn't a 10-digit US number. */
export function phoneKey(raw: string | null | undefined): string | null {
  let d = (raw ?? "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  return d.length === 10 && !/^[01]/.test(d) ? d : null;
}
export const formatPhone = (key: string | null) => (key ? `(${key.slice(0, 3)}) ${key.slice(3, 6)}-${key.slice(6)}` : "");

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const cleanEmail = (raw: string | null | undefined): string | null => {
  const e = (raw ?? "").trim().toLowerCase();
  return EMAIL.test(e) ? e : null;
};

/** "acme.com", "http://acme.com/" → "https://acme.com". Null if it doesn't look like a website. */
export function cleanWebsite(raw: string | null | undefined): string | null {
  const t = (raw ?? "").trim();
  if (!t) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
    if (!u.hostname.includes(".") || /\s/.test(u.hostname)) return null;
    return `${u.protocol}//${u.hostname.replace(/^www\./i, "www.")}${u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "")}`;
  } catch {
    return null;
  }
}

export type ShareInput = { executiveId: string; ratePercent: number };

/**
 * Who earns commission when the lead becomes a client. The total is the usual 10%: Jose alone, or split with the
 * referrer (5% each) when there is one. Owners can change this on the lead.
 */
export function defaultShares(i: { ownerExecutiveId: string | null; referrerExecutiveId: string | null }): ShareInput[] {
  const { ownerExecutiveId: o, referrerExecutiveId: r } = i;
  if (o && r && o !== r) return [{ executiveId: o, ratePercent: 5 }, { executiveId: r, ratePercent: 5 }];
  const only = o ?? r;
  return only ? [{ executiveId: only, ratePercent: 10 }] : [];
}

export function validShares(shares: ShareInput[]): string | null {
  if (shares.length === 0) return null;
  if (new Set(shares.map((s) => s.executiveId)).size !== shares.length) return "Each person can appear only once in the commission split.";
  if (shares.some((s) => !(s.ratePercent > 0 && s.ratePercent <= 30))) return "Each commission share must be more than 0% and at most 30%.";
  if (shares.reduce((n, s) => n + s.ratePercent, 0) > 30 + 1e-9) return "The commission split can't add up to more than 30%.";
  return null;
}

/** The reason a lead needs for "not now": these go to nurture follow-up rather than staying lost. */
export const isNotNow = (reason: string | null | undefined) => /^\s*not now\b/i.test(reason ?? "");

export const daysBetween = (a: Date, b: Date) => Math.floor((b.getTime() - a.getTime()) / 86400_000);

/** Who the lead finder should bring in: home-service trades in these states, doing at least this much a year. */
export const TARGET_STATES = ["FL", "GA"] as const;
export const MIN_ANNUAL_REVENUE_CENTS = 200_000 * 100;

const STATE_NAMES: Record<string, string> = { florida: "FL", georgia: "GA" };
/** "fl", "Florida" or " GA " become "FL" / "GA". Any other state comes back as its two letters, or null if unreadable. */
export function normalizeState(raw: string | null | undefined): string | null {
  const t = (raw ?? "").trim();
  if (!t) return null;
  const named = STATE_NAMES[t.toLowerCase()];
  if (named) return named;
  return /^[A-Za-z]{2}$/.test(t) ? t.toUpperCase() : null;
}
export const inTargetState = (state: string | null) => !!state && (TARGET_STATES as readonly string[]).includes(state);

/** "$250,000", "250000" or 250000 become cents. Null when it isn't a number. */
export function revenueToCents(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(raw.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

/** The tag shown on a lead: where it came from. */
export function leadTag(l: { source: "MANUAL" | "PARTNER" | "BOT"; partner?: { name: string } | null }): { label: string; kind: "referral" | "bot" | "manual" } {
  if (l.source === "BOT") return { label: "Bot lead", kind: "bot" };
  if (l.source === "PARTNER") return { label: `Referral from ${l.partner?.name ?? "a partner"}`, kind: "referral" };
  return { label: "Added by hand", kind: "manual" };
}
