import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { db } from "@/lib/db";
import { resetDb } from "../helpers/db";
import { saveCancelNote } from "@/billing/cancelNote";

async function sub() {
  const c = await db.client.create({ data: { name: "Sample Person", companyName: "Example Co LLC" } });
  return db.clientSubscription.create({ data: { clientId: c.id, stripeSubscriptionId: "sub_sample1", cancelReason: "Price" } });
}

describe("saveCancelNote", () => {
  beforeEach(resetDb);
  it("saves the date, kind and note and writes the audit log", async () => {
    await sub();
    const r = await saveCancelNote({ subscriptionId: "sub_sample1", requestedOn: "2026-12-03", kind: "PAUSE", note: "  Paused at his request  " }, null);
    expect(r.ok).toBe(true);
    const s = await db.clientSubscription.findUniqueOrThrow({ where: { stripeSubscriptionId: "sub_sample1" } });
    expect(s.cancelRequestedAt?.toISOString().slice(0, 10)).toBe("2026-12-03");
    expect(s.cancelKind).toBe("PAUSE");
    expect(s.cancelReason).toBe("Paused at his request");
    expect(await db.auditLog.count({ where: { action: "cancel_note_saved" } })).toBe(1);
  });
  it("goes back to Stripe's date when the date is cleared, and CANCELLED clears the kind", async () => {
    await sub();
    await saveCancelNote({ subscriptionId: "sub_sample1", requestedOn: "2026-12-03", kind: "MERGE", note: "x" }, null);
    await saveCancelNote({ subscriptionId: "sub_sample1", requestedOn: "", kind: "CANCELLED", note: "" }, null);
    const s = await db.clientSubscription.findUniqueOrThrow({ where: { stripeSubscriptionId: "sub_sample1" } });
    expect(s).toMatchObject({ cancelRequestedAt: null, cancelKind: null, cancelReason: null });
  });
  it("accepts PRICE (hidden, client staying)", async () => {
    const { HIDDEN, STAYING } = await import("@/billing/cancelNote");
    await sub();
    expect((await saveCancelNote({ subscriptionId: "sub_sample1", requestedOn: "", kind: "PRICE", note: "Price update to $700 in January" }, null)).ok).toBe(true);
    expect((await db.clientSubscription.findUniqueOrThrow({ where: { stripeSubscriptionId: "sub_sample1" } })).cancelKind).toBe("PRICE");
    expect(HIDDEN.has("PRICE") && STAYING.has("PRICE")).toBe(true);
  });
  it("refuses a bad kind, a bad or future date, and an unknown subscription", async () => {
    await sub();
    expect((await saveCancelNote({ subscriptionId: "sub_sample1", requestedOn: "", kind: "NOPE", note: "" }, null)).ok).toBe(false);
    expect((await saveCancelNote({ subscriptionId: "sub_sample1", requestedOn: "12/03/2026", kind: "PAUSE", note: "" }, null)).ok).toBe(false);
    expect((await saveCancelNote({ subscriptionId: "sub_sample1", requestedOn: "2030-01-01", kind: "PAUSE", note: "" }, null)).ok).toBe(false);
    expect((await saveCancelNote({ subscriptionId: "sub_missing", requestedOn: "", kind: "PAUSE", note: "" }, null)).ok).toBe(false);
  });
});
