import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { mergeCandidates, mergeClients } from "@/clients/merge";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const as = (role: string) => (sessionRef.current = { user: { id: "u1", email: "u@bc.test", name: "U", role, totpEnabled: true }, twoFactorVerified: true });

let pkg = "";
let ace = "";
let direct = "";

beforeEach(async () => {
  await resetDb();
  await db.user.create({ data: { id: "u1", email: "u@bc.test", name: "U", role: "OWNER" } });
  pkg = (await db.package.create({ data: { name: "Essentials", monthlyPriceCents: 35000, onboardingFeeCents: 0 } })).id;
  // The ACE record (company + contact) and the Stripe subscription the same business set up on its own.
  ace = (await db.client.create({ data: { name: "Deborah Yorke", companyName: "Juke N Jive Braselton", email: "j@x.co", type: "ACE", aceSlotId: "slot1", packageId: pkg, status: "PREPAID_ACE" } })).id;
  await db.aceSlot.create({ data: { id: "slot1", batchId: "b", packageId: pkg, clientId: ace } });
  direct = (await db.client.create({ data: { name: "Juke N Jive Braselton", email: "j@x.co", stripeCustomerId: "cus_J", stripeSubscriptionId: "sub_J", subscriptionStatus: "active", packageId: pkg, status: "CURRENT" } })).id;
  await db.clientSubscription.create({ data: { clientId: direct, stripeSubscriptionId: "sub_J", packageId: pkg } });
  await db.invoice.create({ data: { stripeInvoiceId: "in_1", clientId: direct, stripeSubscriptionId: "sub_J", status: "paid", kind: "SUBSCRIPTION", subtotalCents: 35000, totalCents: 35000, amountPaidCents: 35000, paidAt: new Date("2026-10-01"), periodStart: new Date("2026-10-01"), periodEnd: new Date("2026-11-01") } });
  await db.clientNote.create({ data: { clientId: direct, authorName: "U", body: "pays by ACH" } });
  as("OWNER");
});

describe("merge clients", () => {
  it("moves everything from the duplicate onto the kept client and removes the duplicate", async () => {
    const r = await mergeClients(ace, direct);
    expect(r).toMatchObject({ ok: true, invoices: 1 });
    expect(await db.client.findUnique({ where: { id: direct } })).toBeNull();
    const k = await db.client.findUniqueOrThrow({ where: { id: ace }, include: { onboarding: true } });
    expect(k).toMatchObject({ name: "Deborah Yorke", companyName: "Juke N Jive Braselton", stripeSubscriptionId: "sub_J", stripeCustomerId: "cus_J", aceSlotId: "slot1", type: "ACE" });
    expect(k.continuationDecision).toBe("CONTINUING");
    expect(await db.invoice.count({ where: { clientId: ace } })).toBe(1);
    expect(await db.clientNote.count({ where: { clientId: ace } })).toBe(1);
    expect((await db.clientSubscription.findUniqueOrThrow({ where: { stripeSubscriptionId: "sub_J" } })).clientId).toBe(ace);
    expect(await db.aceSlot.findUniqueOrThrow({ where: { id: "slot1" } })).toMatchObject({ clientId: ace });
    expect(await db.auditLog.count({ where: { action: "clients_merged" } })).toBe(1);
  });

  it("an ACE client marked ending becomes continuing, with no end date, when a live subscription is merged in", async () => {
    await db.client.update({ where: { id: ace }, data: { continuationDecision: "ENDING", endedAt: new Date("2026-12-01") } });
    await mergeClients(ace, direct);
    expect(await db.client.findUniqueOrThrow({ where: { id: ace } })).toMatchObject({ continuationDecision: "CONTINUING", endedAt: null });
  });

  it("when both have a main package, the duplicate's becomes an extra package", async () => {
    await db.client.update({ where: { id: ace }, data: { stripeSubscriptionId: "sub_A", stripeCustomerId: "cus_J" } });
    await mergeClients(ace, direct);
    const k = await db.client.findUniqueOrThrow({ where: { id: ace } });
    expect(k.stripeSubscriptionId).toBe("sub_A");
    expect((await db.clientSubscription.findUniqueOrThrow({ where: { stripeSubscriptionId: "sub_J" } })).clientId).toBe(ace);
  });

  it("refuses different Stripe customers when the kept client has its own subscription", async () => {
    await db.client.update({ where: { id: ace }, data: { stripeSubscriptionId: "sub_A", stripeCustomerId: "cus_other" } });
    expect((await mergeClients(ace, direct)).ok).toBe(false);
    expect(await db.client.findUnique({ where: { id: direct } })).not.toBeNull();
  });

  it("refuses two onboarding records, itself, and non-owners", async () => {
    await db.onboarding.create({ data: { clientId: ace, packageId: null, details: {} } });
    await db.onboarding.create({ data: { clientId: direct, packageId: null, details: {} } });
    expect((await mergeClients(ace, direct)).ok).toBe(false);
    expect((await mergeClients(ace, ace)).ok).toBe(false);
    as("ADMIN");
    expect((await mergeClients(ace, direct)).ok).toBe(false);
  });

  it("lists the likely duplicate first", async () => {
    await db.client.create({ data: { name: "Someone Else", email: "o@x.co" } });
    const list = await mergeCandidates(ace);
    expect(list[0]).toMatchObject({ id: direct, likely: true });
  });
});
