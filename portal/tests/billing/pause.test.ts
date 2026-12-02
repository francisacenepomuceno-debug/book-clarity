import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { pauseClientNow, resumePausedClientNow } from "@/billing/pause";
import { can } from "@/auth/permissions";
import { remindable } from "@/notify/payments";
import { resetDb } from "../helpers/db";

const stripe = { subscriptions: { update: vi.fn(async (_id: string, _p: Record<string, unknown>, _o?: Record<string, unknown>) => ({})) } };
const s = stripe as unknown as Stripe;
let clientId = "";

beforeEach(async () => {
  await resetDb();
  stripe.subscriptions.update.mockClear();
  clientId = (await db.client.create({ data: { name: "Valle Roofing", email: "v@x.co", stripeCustomerId: "cus_V", stripeSubscriptionId: "sub_1", subscriptionStatus: "active", status: "CURRENT" } })).id;
  await db.clientSubscription.createMany({ data: [{ clientId, stripeSubscriptionId: "sub_1", status: "active" }, { clientId, stripeSubscriptionId: "sub_2", status: "active" }, { clientId, stripeSubscriptionId: "sub_old", status: "canceled", endedAt: new Date("2026-01-01") }] });
});

describe("pause by hand", () => {
  it("pauses every live subscription in Stripe, marks the client Paused, then resumes", async () => {
    expect(await pauseClientNow(clientId, null, " until further notice ", s)).toEqual({ ok: true });
    const ids = stripe.subscriptions.update.mock.calls.map((c) => c[0]);
    expect(ids.sort()).toEqual(["sub_1", "sub_2"]); // the ended one is left alone
    expect(stripe.subscriptions.update.mock.calls[0][1]).toMatchObject({ pause_collection: { behavior: "void" } });
    const paused = await db.client.findUniqueOrThrow({ where: { id: clientId } });
    expect(paused.status).toBe("PAUSED");
    expect(paused.pausedNote).toBe("until further notice");
    expect(remindable({ ...paused, pausedAt: paused.pausedAt }, new Date())).toBe(false);
    expect(await db.auditLog.count({ where: { action: "client_paused" } })).toBe(1);

    expect((await pauseClientNow(clientId, null, "", s)).ok).toBe(false); // already paused

    stripe.subscriptions.update.mockClear();
    expect(await resumePausedClientNow(clientId, null, s)).toEqual({ ok: true });
    expect(stripe.subscriptions.update.mock.calls[0][1]).toMatchObject({ pause_collection: "" });
    const back = await db.client.findUniqueOrThrow({ where: { id: clientId } });
    expect(back.pausedAt).toBeNull();
    expect(back.status).toBe("CURRENT");
    expect((await resumePausedClientNow(clientId, null, s)).ok).toBe(false); // not paused any more
  });

  it("refuses a suspended or ended client, and leaves the client unpaused when Stripe fails", async () => {
    await db.client.update({ where: { id: clientId }, data: { suspendedAt: new Date() } });
    expect((await pauseClientNow(clientId, null, "", s)).ok).toBe(false);
    await db.client.update({ where: { id: clientId }, data: { suspendedAt: null } });
    stripe.subscriptions.update.mockRejectedValueOnce(new Error("boom"));
    const r = await pauseClientNow(clientId, null, "", s);
    expect(r.ok).toBe(false);
    expect((await db.client.findUniqueOrThrow({ where: { id: clientId } })).pausedAt).toBeNull();
  });

  it("is allowed for the Super Admin and Owners only", () => {
    expect(can("SUPER_ADMIN", "clients.pause")).toBe(true);
    expect(can("OWNER", "clients.pause")).toBe(true);
    expect(can("ADMIN", "clients.pause")).toBe(false);
  });
});
