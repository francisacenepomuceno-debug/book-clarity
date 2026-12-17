import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signed, non-expiring public links (e.g. a setup or payment link sent to a client or to ACE).
 * They're revoked by the state of the thing they point at, not by time. Rotating AUTH_SECRET revokes them all.
 * A link is only as safe as AUTH_SECRET: without a real one (32+ characters) nothing is signed or accepted.
 */
const secret = (): string | null => {
  const s = process.env.AUTH_SECRET ?? "";
  return s.length >= 32 ? s : null;
};

const mac = (purpose: string, id: string, key: string) => createHmac("sha256", key).update(`${purpose}:${id}`).digest("base64url");

export function signLink(purpose: string, id: string): string {
  const key = secret();
  if (!key) throw new Error("AUTH_SECRET must be at least 32 characters");
  return `${id}.${mac(purpose, id, key)}`;
}

export function verifyLink(purpose: string, token: string): string | null {
  const key = secret();
  if (!key) return null;
  const [id, sig] = token.split(".");
  if (!id || !sig) return null;
  const expected = Buffer.from(mac(purpose, id, key));
  const got = Buffer.from(sig);
  return expected.length === got.length && timingSafeEqual(expected, got) ? id : null;
}
