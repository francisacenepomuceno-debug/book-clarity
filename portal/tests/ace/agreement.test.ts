import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { changeContinuationPackage, changeContinuationPackageNow, confirmContinuationPackage, continuationOffer, countersignContinuation, executedContinuationPdf, renderOffer, signContinuation } from "@/ace/agreement";
import { continuationToken, markContinuing, onSetupCompleted, startSetupFromToken } from "@/ace/continuation";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const OWNER = { user: { id: "o", email: "o@x.co", name: "Olivia Owner", role: "OWNER", totpEnabled: true }, twoFactorVerified: true };
const ADMIN = { user: { id: "a", email: "a@x.co", name: "A", role: "ADMIN", totpEnabled: false }, twoFactorVerified: false };

const fake = {
  customers: { create: vi.fn(async () => ({ id: "cus_new" })), update: vi.fn(async () => ({})) },
  checkout: { sessions: { create: vi.fn(async () => ({ id: "cs_1", url: "https://checkout.stripe.test/cs_1" })) } },
  setupIntents: { retrieve: vi.fn(async () => ({ id: "seti_1", payment_method: "pm_1" })) },
  prices: { create: vi.fn(async () => ({ id: "price_custom" })) },
  subscriptions: { create: vi.fn(async (_p: Record<string, unknown>) => ({ id: "sub_new" })) },
};
vi.mock("@/stripe/client", () => ({ getStripe: () => fake }));

const DAY = 86400_000;
const essentialsText = readFileSync("contracts/essentials.txt", "utf8");
let essentials = "";
let growth = "";
let custom = "";
let clientId = "";
let token = "";

const session = (agreement: boolean) =>
  ({ id: "cs_1", object: "checkout.session", mode: "setup", customer: "cus_new", setup_intent: "seti_1", metadata: { kind: "ACE_CONTINUATION", clientId, ...(agreement ? { agreement: "1" } : {}) } }) as unknown as Stripe.Checkout.Session;
const sign = (name = "Pat Trial") => signContinuation(token, { agree: true, signerName: name }, "9.9.9.9");

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  sessionRef.current = OWNER;
  essentials = (await db.package.create({ data: { name: "Essentials", monthlyPriceCents: 40000, onboardingFeeCents: 50000, stripePriceId: "price_ess", contractTemplate: essentialsText } })).id;
  growth = (await db.package.create({ data: { name: "Growth", monthlyPriceCents: 65000, onboardingFeeCents: 50000, stripePriceId: "price_growth", contractTemplate: essentialsText } })).id;
  custom = (await db.package.create({ data: { name: "Enterprise Custom", monthlyPriceCents: 0, onboardingFeeCents: 0, isCustom: true, contractTemplate: essentialsText } })).id;
  const until = new Date(Date.now() + 20 * DAY);
  const c = await db.client.create({ data: { name: "Pat Trial", email: "pat@x.co", type: "ACE", status: "PREPAID_ACE", acePrepaidUntil: until, packageId: essentials } });
  clientId = c.id;
  const batch = await db.aceBatch.create({ data: { purchasedAt: new Date(), totalCents: 1, createdById: "u", paidAt: new Date() } });
  const slot = await db.aceSlot.create({ data: { batchId: batch.id, packageId: essentials, clientId, startDate: new Date(), prepaidUntil: until } });
  await db.client.update({ where: { id: clientId }, data: { aceSlotId: slot.id } });
  await db.onboarding.create({ data: { clientId, packageId: essentials, details: { business: "Trial Bakery LLC", firstName: "Pat", signerName: "Pat Trial", phone: "555", address1: "1 Main St", city: "Miami", state: "FL", zip: "33101" } } });
  await markContinuing(clientId, "https://portal.test");
  token = continuationToken(clientId);
  await confirmContinuationPackage(clientId, essentials, null);
});

describe("package first, then the client signs once", () => {
  it("the client cannot sign until an Owner confirms the package; confirming applies the choice and tells the client", async () => {
    await db.client.update({ where: { id: clientId }, data: { continuationPackageConfirmedAt: null, continuationPackageConfirmedById: null } });
    const blocked = await sign();
    expect(blocked.ok).toBe(false);
    expect(await db.continuationAgreement.count()).toBe(0);

    sessionRef.current = ADMIN;
    expect((await confirmContinuationPackage(clientId, growth, null)).ok).toBe(false);
    sessionRef.current = OWNER;
    const r = await confirmContinuationPackage(clientId, growth, null);
    expect(r).toMatchObject({ ok: true, direction: "upgrade", emailed: true });
    const c = await db.client.findUniqueOrThrow({ where: { id: clientId } });
    expect(c.continuationPackageId).toBe(growth);
    expect(c.continuationPackageConfirmedAt).not.toBeNull();
    expect(await db.notification.count({ where: { clientId, key: { startsWith: "ace-agreement-ready:" } } })).toBe(2); // the first from beforeEach, then this one

    expect((await sign()).ok).toBe(true);
    const a = await db.continuationAgreement.findFirstOrThrow();
    expect(a.packageId).toBe(growth);
  });
});

describe("the continuation agreement", () => {
  it("says billing starts after the ACE period, with no onboarding fee, for the package they will pay for", async () => {
    const offer = await continuationOffer(clientId);
    if ("error" in offer) throw new Error(offer.error);
    expect(offer).toMatchObject({ packageName: "Essentials", monthlyCents: 40000, changed: false });
    const { text } = renderOffer(offer);
    expect(text).toMatch(/^Continuation Agreement/);
    expect(text).toContain("Package: Essentials");
    expect(text).toContain("There is no onboarding fee.");
    expect(text).toContain("$400.00");
    expect(text).not.toMatch(/14 days after the onboarding fee/);
    expect(text).not.toMatch(/QuickBooks Online Account Currently/);
    expect(text).toContain("Trial Bakery LLC");
  });

  it("is signed by the client once, with a record, and asks Owners to countersign", async () => {
    expect((await sign("Someone Else")).ok).toBe(false);
    expect(await sign()).toEqual({ ok: true });
    const a = await db.continuationAgreement.findFirstOrThrow({ where: { clientId } });
    expect(a).toMatchObject({ packageId: essentials, monthlyCents: 40000, signerName: "Pat Trial", signerIp: "9.9.9.9", countersignedAt: null, voidedAt: null });
    expect(a.signedText).toContain("Signed electronically by Pat Trial");
    expect(a.signedHash).toHaveLength(64);
    expect(await db.auditLog.count({ where: { action: "continuation_agreement_signed" } })).toBe(1);
    expect((await sign()).ok).toBe(false); // already signed
    expect((await signContinuation(token, { agree: false, signerName: "Pat Trial" }, "x")).ok).toBe(false);
  });

  it("must be signed before payment setup opens", async () => {
    expect(await startSetupFromToken(token, "https://portal.test")).toEqual({ error: "Please review and sign your agreement first." });
    await sign();
    expect(await startSetupFromToken(token, "https://portal.test")).toEqual({ url: "https://checkout.stripe.test/cs_1" });
  });

  it("Owners countersign it; Admins can't; the signed PDF exists afterwards", async () => {
    await sign();
    const a = await db.continuationAgreement.findFirstOrThrow({ where: { clientId } });
    expect(await executedContinuationPdf(a.id)).toBeNull();
    sessionRef.current = ADMIN;
    expect((await countersignContinuation(a.id)).ok).toBe(false);
    sessionRef.current = OWNER;
    expect(await countersignContinuation(a.id)).toEqual({ ok: true });
    expect((await countersignContinuation(a.id)).ok).toBe(false);
    const pdf = await executedContinuationPdf(a.id);
    expect(pdf?.bytes.length).toBeGreaterThan(1000);
    expect(await db.auditLog.count({ where: { action: "continuation_agreement_countersigned" } })).toBe(1);
  });
});

describe("upgrade or downgrade when they continue", () => {
  it("an upgrade changes the offer, and a downgrade back is recognised", async () => {
    expect(await changeContinuationPackageNow(clientId, growth, null, "o")).toEqual({ ok: true, direction: "upgrade", voided: false });
    const up = await continuationOffer(clientId);
    expect(up).toMatchObject({ packageName: "Growth", monthlyCents: 65000, changed: true });
    expect(await changeContinuationPackageNow(clientId, essentials, null, "o")).toEqual({ ok: true, direction: "downgrade", voided: false });
    expect(await continuationOffer(clientId)).toMatchObject({ packageName: "Essentials", changed: false });
    expect((await db.client.findUniqueOrThrow({ where: { id: clientId } })).continuationPackageId).toBeNull();
    expect(await changeContinuationPackageNow(clientId, essentials, null, "o")).toEqual({ ok: true, direction: "same", voided: false });
    expect(await db.auditLog.count({ where: { action: "ace_continuation_package_changed" } })).toBe(2);
  });

  it("voids an agreement already signed for the old package, so the client signs again", async () => {
    await sign();
    const r = await changeContinuationPackageNow(clientId, growth, null, "o");
    expect(r).toEqual({ ok: true, direction: "upgrade", voided: true });
    expect(await db.continuationAgreement.count({ where: { clientId, voidedAt: { not: null } } })).toBe(1);
    expect(await startSetupFromToken(token, "https://portal.test")).toEqual({ error: "Please review and sign your agreement first." });
    expect(await sign()).toEqual({ ok: true });
    const fresh = await db.continuationAgreement.findFirstOrThrow({ where: { clientId, voidedAt: null } });
    expect(fresh).toMatchObject({ packageId: growth, monthlyCents: 65000 });
    expect(await startSetupFromToken(token, "https://portal.test")).toEqual({ url: "https://checkout.stripe.test/cs_1" });
  });

  it("a Custom package needs a price; packages without a Stripe price or inactive ones are refused", async () => {
    expect((await changeContinuationPackageNow(clientId, custom, null, "o")).ok).toBe(false);
    expect(await changeContinuationPackageNow(clientId, custom, 250000, "o")).toEqual({ ok: true, direction: "upgrade", voided: false });
    expect(await continuationOffer(clientId)).toMatchObject({ packageName: "Enterprise Custom", monthlyCents: 250000 });
    await db.package.update({ where: { id: growth }, data: { stripePriceId: null } });
    expect((await changeContinuationPackageNow(clientId, growth, null, "o")).ok).toBe(false);
    await db.package.update({ where: { id: growth }, data: { stripePriceId: "price_growth", active: false } });
    expect((await changeContinuationPackageNow(clientId, growth, null, "o")).ok).toBe(false);
  });

  it("only Owners and the Super Admin can change it, and not once the client is on autopay", async () => {
    sessionRef.current = ADMIN;
    expect((await changeContinuationPackage(clientId, growth, null)).ok).toBe(false);
    sessionRef.current = OWNER;
    expect((await changeContinuationPackage(clientId, growth, null)).ok).toBe(true);
    await db.client.update({ where: { id: clientId }, data: { stripeSubscriptionId: "sub_x" } });
    expect((await changeContinuationPackageNow(clientId, essentials, null, "o")).ok).toBe(false);
  });

  it("autopay starts on the new package only with a current signed agreement, and the client moves to it", async () => {
    await changeContinuationPackageNow(clientId, growth, null, "o");
    await onSetupCompleted(session(true), fake as unknown as Stripe); // not signed yet
    expect(fake.subscriptions.create).not.toHaveBeenCalled();
    await sign();
    await onSetupCompleted(session(true), fake as unknown as Stripe);
    expect(fake.subscriptions.create.mock.calls[0][0]).toMatchObject({ items: [{ price: "price_growth" }] });
    const c = await db.client.findUniqueOrThrow({ where: { id: clientId } });
    expect(c).toMatchObject({ stripeSubscriptionId: "sub_new", packageId: growth, continuationPackageId: null });
  });
});
