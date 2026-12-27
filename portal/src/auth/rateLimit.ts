import { headers } from "next/headers";
import { db } from "@/lib/db";

export const WINDOW_MINUTES = 15;
const WINDOW_MS = WINDOW_MINUTES * 60_000;

/**
 * Where the request came from. On Vercel the platform sets these headers itself, so a visitor cannot choose their
 * own. Null when there is no request (tests, scripts) or no address; callers then skip the per-address limits.
 */
export async function clientIp(): Promise<string | null> {
  try {
    const h = await headers();
    const ip = h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0];
    return ip?.trim().slice(0, 64) || null;
  } catch {
    return null;
  }
}

export type Limit = { key: string; max: number };

/** True if any of the keys already has its maximum failures inside the window. */
export async function isLimited(limits: Limit[], now: Date = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - WINDOW_MS);
  const counts = await Promise.all(limits.map((l) => db.loginAttempt.count({ where: { key: l.key, at: { gt: since } } })));
  return limits.some((l, i) => counts[i] >= l.max);
}

/** Counts one failed attempt against each key. Also tidies away rows too old to matter, now and then. */
export async function recordFailure(keys: string[], now: Date = new Date()): Promise<void> {
  await db.loginAttempt.createMany({ data: keys.map((key) => ({ key, at: now })) });
  if (Math.random() < 0.02) await db.loginAttempt.deleteMany({ where: { at: { lt: new Date(now.getTime() - 24 * 3600_000) } } });
}

/** A correct sign-in clears that person's failures from that place, so a few typos never add up to a lockout. */
export async function clearFailures(key: string): Promise<void> {
  await db.loginAttempt.deleteMany({ where: { key } });
}
