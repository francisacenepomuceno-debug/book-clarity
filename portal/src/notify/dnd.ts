import { db } from "@/lib/db";

const LOOKBACK_DAYS = 60;

export type DndBlock = { channels: ("email" | "text")[]; since: Date };

/**
 * Is GHL refusing to message this client because Do Not Disturb is on? Looks at the client's recent notices: a failure
 * that says DND is active counts until a later notice on that channel goes through (so it clears itself once staff
 * turn DND off in GHL).
 */
export async function dndBlock(clientId: string, now: Date = new Date()): Promise<DndBlock | null> {
  const since = new Date(now.getTime() - LOOKBACK_DAYS * 86400_000);
  const rows = await db.notification.findMany({
    where: { clientId, createdAt: { gte: since }, OR: [{ status: "FAILED", error: { contains: "DND" } }, { status: "SENT" }] },
    orderBy: { createdAt: "desc" },
    select: { status: true, error: true, channels: true, createdAt: true },
    take: 50,
  });
  const cleared = new Set<"email" | "text">();
  const blocked = new Map<"email" | "text", Date>();
  for (const r of rows) {
    if (r.status === "SENT") {
      if (r.channels.includes("email")) cleared.add("email");
      if (r.channels.includes("sms")) cleared.add("text");
      continue;
    }
    const e = r.error ?? "";
    if (!/DND/i.test(e)) continue;
    const hit: ("email" | "text")[] = [];
    if (/DND_ACTIVE_EMAIL|DND is active for Email/i.test(e)) hit.push("email");
    if (/DND_ACTIVE_SMS|DND is active for SMS/i.test(e)) hit.push("text");
    if (hit.length === 0) hit.push("email");
    for (const c of hit) if (!cleared.has(c) && !blocked.has(c)) blocked.set(c, r.createdAt);
  }
  if (blocked.size === 0) return null;
  return { channels: [...blocked.keys()], since: [...blocked.values()].sort((a, b) => a.getTime() - b.getTime())[0] };
}
