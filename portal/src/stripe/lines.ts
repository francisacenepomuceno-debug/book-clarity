import type Stripe from "stripe";

export const CARD_FEE_METADATA_KEY = "bc_card_fee";

/**
 * A line is a card-fee line if the portal added it (metadata) or it is one of the
 * pre-existing "3% Credit Card Fee" subscription items (matched by description).
 */
export function isCardFeeLine(line: Pick<Stripe.InvoiceLineItem, "description" | "metadata">): boolean {
  if (line.metadata?.[CARD_FEE_METADATA_KEY] === "1") return true;
  return /credit card (processing )?fee|processing fee \(3%\)/i.test(line.description ?? "");
}

/** One-off onboarding fee lines (excluded from commission and package revenue). */
export function isOnboardingLine(line: Pick<Stripe.InvoiceLineItem, "description" | "metadata">): boolean {
  // "Onboarding fee" lines only, so a package with "onboarding" somewhere in its name isn't taken for the fee.
  return line.metadata?.kind === "ONBOARDING" || /onboarding fee/i.test(line.description ?? "");
}

export function subscriptionIdOf(inv: Stripe.Invoice): string | null {
  const legacy = (inv as unknown as { subscription?: string | { id: string } | null }).subscription;
  if (legacy) return typeof legacy === "string" ? legacy : legacy.id;
  const s = inv.parent?.subscription_details?.subscription;
  if (!s) return null;
  return typeof s === "string" ? s : s.id;
}

export const idOf = (x: string | { id: string } | null | undefined): string | null =>
  !x ? null : typeof x === "string" ? x : x.id;

/** A line's amount after its share of any discount (a 20% coupon also reduces the card-fee line). */
export function netLineAmount(line: Pick<Stripe.InvoiceLineItem, "amount"> & { discount_amounts?: { amount: number }[] | null }): number {
  return line.amount - (line.discount_amounts ?? []).reduce((n, d) => n + d.amount, 0);
}

/**
 * The period of service an invoice pays for, from its package lines (card-fee lines share it). Stripe's own invoice-level
 * period looks back one cycle on a monthly renewal (and is zero-length on a first bill), so it must not be shown.
 * Null for anything that isn't a subscription bill, and for onboarding-fee lines, which have no service period.
 */
export function servicePeriodOf(inv: Stripe.Invoice): { start: Date; end: Date } | null {
  if (!subscriptionIdOf(inv)) return null;
  // Not the onboarding fee, and not a $0 "Trial period for …" line: that one spans the whole free trial, not what the bill pays for.
  const lines = (inv.lines?.data ?? []).filter((l) => !isOnboardingLine(l) && !TRIAL_LINE.test(l.description ?? ""));
  const spans = lines
    .map((l) => (l as { period?: { start?: number; end?: number } }).period)
    .filter((p): p is { start: number; end: number } => !!p?.start && !!p?.end && p.end > p.start);
  if (spans.length) return { start: new Date(Math.min(...spans.map((p) => p.start)) * 1000), end: new Date(Math.max(...spans.map((p) => p.end)) * 1000) };
  // A package billed ahead by hand ("Essential Package: January 6 to February 6, 2027") carries its dates in the line's text.
  for (const l of lines) {
    const p = periodFromText(l.description ?? "");
    if (p) return p;
  }
  return null;
}

const TRIAL_LINE = /^trial period\b/i;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** "January 6 to February 6, 2027" → those two dates (noon UTC, so the day doesn't shift with the time zone). */
export function periodFromText(text: string): { start: Date; end: Date } | null {
  const m = text.match(/\b([A-Za-z]{3,9})\.? (\d{1,2})(?:, (\d{4}))? (?:to|-|–) ([A-Za-z]{3,9})\.? (\d{1,2}), (\d{4})\b/);
  if (!m) return null;
  const mon = (n: string) => MONTHS.findIndex((x) => x === n.toLowerCase() || x.slice(0, 3) === n.toLowerCase());
  const sm = mon(m[1]);
  const em = mon(m[4]);
  if (sm < 0 || em < 0) return null;
  const endYear = Number(m[6]);
  const startYear = m[3] ? Number(m[3]) : sm > em ? endYear - 1 : endYear;
  const start = new Date(Date.UTC(startYear, sm, Number(m[2]), 12));
  const end = new Date(Date.UTC(endYear, em, Number(m[5]), 12));
  return end > start ? { start, end } : null;
}
