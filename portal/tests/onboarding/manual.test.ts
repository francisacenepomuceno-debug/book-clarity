import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { addToPipeline, completeStepManually } from "@/onboarding/manual";
import { onPaymentFailedNotice } from "@/notify/payments";
import { listOnboardings } from "@/onboarding/overview";
import { stageOfRow } from "@/domain/pipeline";
import { nextStep } from "@/domain/onboarding";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const sent = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock("@/notify/send", () => ({ sendNotice: vi.fn(async (n: { key: string }) => { sent.list.push(n.key); return "SENT"; }) }));
const as = (role: string) => (sessionRef.current = { user: { id: "u1", email: "j@x.co", name: "Jose", role, totpEnabled: true }, twoFactorVerified: true });

let clientId: string;
beforeEach(async () => {
  await resetDb();
  sent.list = [];
  as("OWNER");
  const p = await db.package.create({ data: { name: "Essentials", monthlyPriceCents: 32000, onboardingFeeCents: 50000, stripePriceId: "price_e" } });
  clientId = (await db.client.create({ data: { name: "Nathan Weathersby", companyName: "ideal siding", email: "n@x.co", stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1", status: "PAST_DUE", packageId: p.id } })).id;
});

describe("adding a client to the onboarding pipeline by hand", () => {
  it("starts them at Not started, sends nothing, and shows them as Onboarding", async () => {
    const r = await addToPipeline(clientId);
    expect(r.ok).toBe(true);
    const rows = await listOnboardings();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ notStarted: true, addedManually: true, step: "details" });
    expect(stageOfRow(rows[0])).toBe("not_started");
    expect((await db.client.findUniqueOrThrow({ where: { id: clientId } })).status).toBe("ONBOARDING");
    expect(sent.list).toEqual([]);
    expect((await addToPipeline(clientId)).ok).toBe(false);
  });

  it("only Owners and the Super Admin can add or mark steps", async () => {
    as("ADMIN");
    await expect(addToPipeline(clientId)).resolves.toMatchObject({ ok: false });
    as("OWNER");
    const { onboardingId } = (await addToPipeline(clientId)) as { ok: true; onboardingId: string };
    as("ADMIN");
    expect((await completeStepManually(onboardingId)).ok).toBe(false);
  });

  it("marking each step done moves them along and completes the onboarding", async () => {
    const { onboardingId } = (await addToPipeline(clientId)) as { ok: true; onboardingId: string };
    const seen: string[] = [];
    for (let i = 0; i < 8; i++) {
      const r = await completeStepManually(onboardingId);
      if (!r.ok) break;
      seen.push(r.step);
    }
    expect(seen).toEqual(["details", "contract", "intake", "payment", "call", "held", "quickbooks"]);
    const o = await db.onboarding.findUniqueOrThrow({ where: { id: onboardingId }, include: { client: true } });
    expect(nextStep(o, "DIRECT")).toBe("done");
    expect(o.completedAt).not.toBeNull();
    expect(o.countersignedAt).not.toBeNull();
    // Complete: they're a normal client again (a live subscription means Current).
    expect(o.client.status).not.toBe("ONBOARDING");
    expect(await db.auditLog.count({ where: { action: "onboarding_step_marked_manually" } })).toBe(7);
  });

  it("no failed-payment email while they're in the pipeline", async () => {
    await addToPipeline(clientId);
    const inv = await db.invoice.create({ data: { stripeInvoiceId: "in_1", clientId, status: "open", kind: "SUBSCRIPTION", subtotalCents: 32000, totalCents: 32000, amountPaidCents: 0, firstFailedAt: new Date(), periodStart: new Date(), periodEnd: new Date() } });
    await onPaymentFailedNotice(inv.id);
    expect(sent.list).toEqual([]);
  });
});

describe("an ACE client added to a slot", () => {
  it("can go in the pipeline, skips the fee step, and finishes after intake and the call", async () => {
    await db.client.update({ where: { id: clientId }, data: { type: "ACE", acePrepaidUntil: new Date("2027-06-07T23:59:59Z"), stripeCustomerId: null, stripeSubscriptionId: null } });
    expect((await addToPipeline(clientId)).ok).toBe(true);
    const o = await db.onboarding.findUniqueOrThrow({ where: { clientId } });
    const steps: string[] = [];
    for (;;) {
      const r = await completeStepManually(o.id);
      if (!r.ok) throw new Error(r.error);
      steps.push(r.step);
      if (r.next === "done") break;
    }
    expect(steps).toEqual(["details", "contract", "intake", "call", "held", "quickbooks"]);
    expect(sent.list).toEqual([]);
  });
});

