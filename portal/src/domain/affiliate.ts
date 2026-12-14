/** Affiliates earn exactly 10% (for 12 paid months, direct clients only; the 12 months come from the commission window). */
export const AFFILIATE_RATE_BP = 1000;

type Share = { name: string; kind: "PARTNER" | "AFFILIATE"; rateBp: number };

/** The first affiliate-rule problem with a split, in plain words, or null when it is fine. */
export function affiliateProblem(shares: Share[], clientType: "DIRECT" | "ACE" | null): string | null {
  for (const s of shares) {
    if (s.kind !== "AFFILIATE") continue;
    if (clientType === "ACE") return `${s.name} is an affiliate, and affiliates don't earn commission on ACE clients.`;
    if (s.rateBp !== AFFILIATE_RATE_BP) return `${s.name} is an affiliate: the rate must be exactly 10%.`;
  }
  return null;
}
