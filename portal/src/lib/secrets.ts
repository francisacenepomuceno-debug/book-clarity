import { timingSafeEqual } from "node:crypto";

/** Compares two secrets without leaking, through timing, how much of them matched. */
export function secretsMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** True when the request carries `Authorization: Bearer <secret>` and the secret is set. */
export function hasBearer(req: Request, secret: string | undefined): boolean {
  if (!secret) return false;
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  return !!given && secretsMatch(given, secret);
}
