import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { resetDb } from "../helpers/db";
import { listMissingOffboardings } from "@/offboarding/missing";

const now = new Date("2027-01-02T15:00:00Z");
let n = 0;
async function client(name: string, subs: { endedAt?: Date | null; cancelAt?: Date | null; cancelKind?: string | null; cancelRequestedAt?: Date | null; cancelReason?: string | null }[], extra: Record<string, unknown> = {}) {
  const c = await db.client.create({ data: { name, companyName: `${name} Co`, email: `${name.toLowerCase()}@example.test`, stripeCustomerId: `cus_${++n}`, stripeSubscriptionId: `sub_m${n}`, ...extra } });
  for (const s of subs) await db.clientSubscription.create({ data: { clientId: c.id, stripeSubscriptionId: `sub_s${++n}`, status: s.endedAt ? "canceled" : "active", ...s } });
  return c;
}
beforeEach(resetDb);

describe("cancelled clients with no offboarding", () => {
  it("lists an ended and a scheduled cancellation, with the recorded request day when there is one", async () => {
    await client("Ended", [{ endedAt: new Date("2026-12-20T12:00:00Z"), cancelRequestedAt: new Date("2026-12-10T12:00:00Z"), cancelReason: "Price" }]);
    await client("Soon", [{ cancelAt: new Date("2027-01-20T12:00:00Z") }]);
    const r = await listMissingOffboardings(now);
    expect(r.map((x) => [x.clientName, x.state, x.endsOn, x.requestedOn, x.requestedKnown])).toEqual([
      ["Ended Co", "Ended", "2026-12-20", "2026-12-10", true],
      ["Soon Co", "Scheduled to end", "2027-01-20", "2027-01-02", false], // not recorded and in the future: today is offered
    ]);
    expect(r[0].reason).toBe("Price");
  });

  it("leaves out clients that have an offboarding (even one called off), that stay, or are not real cancellations", async () => {
    const had = await client("Had", [{ endedAt: new Date("2026-12-20T12:00:00Z") }]);
    await db.offboarding.create({ data: { clientId: had.id, requestedAt: new Date("2026-12-10T12:00:00Z"), refund: "NO_REFUND", withdrawnAt: new Date("2026-12-12T12:00:00Z") } });
    await client("OtherActive", [{ endedAt: new Date("2026-12-20T12:00:00Z") }, {}]);
    await client("Paused", [{ cancelAt: new Date("2027-01-20T12:00:00Z"), cancelKind: "PAUSE" }]);
    await client("Merged", [{ endedAt: new Date("2026-12-20T12:00:00Z"), cancelKind: "MERGE" }, {}]);
    await client("PauseFlag", [{ endedAt: new Date("2026-12-20T12:00:00Z") }], { pausedAt: new Date("2026-12-01T12:00:00Z") });
    await client("Old", [{ endedAt: new Date("2025-01-20T12:00:00Z") }]);
    expect(await listMissingOffboardings(now)).toEqual([]);
  });

  it("lists a client once even with two ended subscriptions", async () => {
    await client("Two", [{ endedAt: new Date("2026-12-01T12:00:00Z") }, { endedAt: new Date("2026-12-20T12:00:00Z") }]);
    const r = await listMissingOffboardings(now);
    expect(r).toHaveLength(1);
    expect(r[0].endsOn).toBe("2026-12-20");
  });
});
