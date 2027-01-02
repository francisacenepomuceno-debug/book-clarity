import { db } from "@/lib/db";
import { dayInTz } from "@/lib/format";

/** Cancellations older than this are not offered (they are history, not something still to wind down). */
export const MISSING_LOOKBACK_DAYS = 180;
/** What staff say a row is, other than a real cancellation: these stay clients, so they never need an offboarding. */
const NOT_A_CANCELLATION = ["PAUSE", "MERGE", "DISCOUNT", "PRICE"];

export type MissingOffboarding = {
  clientId: string;
  clientName: string;
  contactName: string | null;
  email: string | null;
  state: "Ended" | "Scheduled to end";
  /** Day the service ended or ends. */
  endsOn: string;
  /** Day the client asked, when staff recorded it; otherwise the end day is offered and marked as a guess. */
  requestedOn: string;
  requestedKnown: boolean;
  reason: string | null;
};

/**
 * Clients whose direct subscription has ended (recently) or is set to end, who have no offboarding at all, and who keep
 * nothing else active. These are the cancellations made before the "Client asked to cancel" button, or straight in Stripe.
 * Read-only: nothing here touches Stripe or sends anything. Pauses, merges, discounts and price changes are left out.
 */
export async function listMissingOffboardings(now: Date = new Date()): Promise<MissingOffboarding[]> {
  const since = new Date(now.getTime() - MISSING_LOOKBACK_DAYS * 86400_000);
  const subs = await db.clientSubscription.findMany({
    where: {
      AND: [
        { OR: [{ endedAt: { gte: since } }, { cancelAt: { not: null }, endedAt: null }] },
        // A null kind means "as Stripe shows it"; a plain NOT ... IN would drop those rows.
        { OR: [{ cancelKind: null }, { cancelKind: { notIn: NOT_A_CANCELLATION } }] },
      ],
      client: { offboardings: { none: {} } },
    },
    include: { client: true },
    orderBy: { createdAt: "asc" },
  });
  const byClient = new Map<string, typeof subs>();
  for (const s of subs) byClient.set(s.clientId, [...(byClient.get(s.clientId) ?? []), s]);

  const out: MissingOffboarding[] = [];
  for (const [clientId, rows] of byClient) {
    // Still a client if any subscription carries on (no end date and none scheduled), or one was marked as staying.
    const staying = await db.clientSubscription.count({
      where: { clientId, OR: [{ endedAt: null, cancelAt: null }, { cancelKind: { in: NOT_A_CANCELLATION } }] },
    });
    if (staying > 0 || rows[0].client.pausedAt) continue;
    const ends = rows.map((r) => r.endedAt ?? r.cancelAt).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0];
    if (!ends) continue;
    const asked = rows.map((r) => r.cancelRequestedAt).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0];
    const today = dayInTz(now);
    const endsOn = dayInTz(ends);
    const c = rows[0].client;
    out.push({
      clientId,
      clientName: c.companyName || c.name,
      contactName: c.companyName ? c.name : null,
      email: c.email,
      state: rows.every((r) => r.endedAt) ? "Ended" : "Scheduled to end",
      endsOn,
      requestedOn: asked ? dayInTz(asked) : endsOn > today ? today : endsOn,
      requestedKnown: !!asked,
      reason: rows.map((r) => r.cancelReason).find((x) => !!x) ?? null,
    });
  }
  return out.sort((a, b) => a.endsOn.localeCompare(b.endsOn));
}
