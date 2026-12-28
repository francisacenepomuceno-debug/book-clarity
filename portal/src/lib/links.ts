import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signed public links (a setup, payment or onboarding link sent to a client or to ACE).
 *
 * Links that open something sensitive expire (see EXPIRY_DAYS). Links people keep and come back to (receipts,
 * unsubscribe, a partner's referral link, contract copies) do not: they are revoked by the state of the thing they
 * point at, not by time. Rotating AUTH_SECRET revokes everything. A link is only as safe as AUTH_SECRET: without a real
 * one (32+ characters) nothing is signed or accepted.
 *
 * Format: an expiring link is `id.expiry.signature` (expiry in base-36 seconds, covered by the signature, so it can't
 * be edited); a non-expiring one is `id.signature`.
 */

/** Days a link of this purpose works. A purpose not listed never expires. */
export const EXPIRY_DAYS: Record<string, number> = {
  "update-payment": 60, // Stripe billing portal for the whole customer
  "sub-payment": 60, // save a card / bank account on one subscription
  "retry-payment": 60, // pay an unpaid invoice
  "ace-card-pay": 60, // ACE batch card payment
  "ace-continue": 60, // ACE client continuing directly
  onboarding: 60, // a client's onboarding steps (contract, intake, payment)
};

/**
 * Links sent before expiry existed carry no date, so they can't be aged. Those for an expiring purpose are accepted
 * until this moment (about two months after expiry shipped, matching the new lifetime), then stop working. Staff send a
 * fresh one the usual way ("Resend link", the Payment update links report, the reminder emails).
 */
export const LEGACY_LINKS_VALID_UNTIL = Date.parse("2027-02-28T00:00:00Z");

export const EXPIRED_LINK_MESSAGE = "This link has expired. Please contact Book Clarity and we'll send you a new one.";

const secret = (): string | null => {
  const s = process.env.AUTH_SECRET ?? "";
  return s.length >= 32 ? s : null;
};

const mac = (purpose: string, body: string, key: string) => createHmac("sha256", key).update(`${purpose}:${body}`).digest("base64url");
const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function signLink(purpose: string, id: string): string {
  const key = secret();
  if (!key) throw new Error("AUTH_SECRET must be at least 32 characters");
  const days = EXPIRY_DAYS[purpose];
  if (days === undefined) return `${id}.${mac(purpose, id, key)}`;
  const exp = Math.floor(Date.now() / 1000 + days * 86400).toString(36);
  return `${id}.${exp}.${mac(purpose, `${id}:${exp}`, key)}`;
}

type Checked = { id: string } | { expired: true } | null;

function check(purpose: string, token: string): Checked {
  const key = secret();
  if (!key) return null;
  const parts = token.split(".");
  const expires = EXPIRY_DAYS[purpose] !== undefined;
  if (parts.length === 2) {
    const [id, sig] = parts;
    if (!id || !sig || !same(mac(purpose, id, key), sig)) return null;
    // An undated link from before expiry existed.
    if (expires && Date.now() >= LEGACY_LINKS_VALID_UNTIL) return { expired: true };
    return { id };
  }
  if (parts.length === 3 && expires) {
    const [id, exp, sig] = parts;
    if (!id || !exp || !sig || !same(mac(purpose, `${id}:${exp}`, key), sig)) return null;
    const at = parseInt(exp, 36) * 1000;
    if (!Number.isFinite(at) || Date.now() >= at) return { expired: true };
    return { id };
  }
  return null;
}

/** The id the link points at, or null when it is forged, for another purpose, or expired. */
export function verifyLink(purpose: string, token: string): string | null {
  const r = check(purpose, token);
  return r && "id" in r ? r.id : null;
}

/** True when the link is genuine but too old: lets a page say "expired" rather than "invalid". */
export function linkExpired(purpose: string, token: string): boolean {
  const r = check(purpose, token);
  return !!r && "expired" in r;
}
