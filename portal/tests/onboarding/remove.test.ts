import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { removeUnpaidOnboarding } from "@/onboarding/remove";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const as = (role: string) => (sessionRef.current = { user: { id: "u1", email: "j@x.co", name: "Jose", role, totpEnabled: true }, twoFactorVerified: true });

async function make(extra: Record<string, unknown> = {}) {
  const user = await db.user.findUnique({ where: { id: "u1" } });
  if (!user) await db.user.create({ data: { id: "u1", email: "j@x.co", name: "Jose", role: "OWNER", passwordHash: "x" } });
  const c = await db.client.create({ data: { name: "Stand-in Client", email: "standin@example.com", type: "DIRECT", status: "ONBOARDING" } });
  const o = await db.onboarding.create({ data: { clientId: c.id, onboardingFeeCents: 35000, ...extra } });
  return { c, o };
}

beforeEach(async () => {
  await resetDb();
  as("OWNER");
});

describe("removing an unpaid onboarding", () => {
  it("deletes the client and onboarding, with an audit entry", async () => {
    const { c, o } = await make();
    await db.clientNote.create({ data: { clientId: c.id, body: "n", authorName: "Jose" } });
    expect(await removeUnpaidOnboarding(o.id)).toEqual({ ok: true });
    expect(await db.client.count({ where: { id: c.id } })).toBe(0);
    expect(await db.onboarding.count()).toBe(0);
    expect(await db.auditLog.count({ where: { action: "onboarding_removed", entityId: c.id } })).toBe(1);
  });

  it("refuses once the fee is paid, and keeps everything", async () => {
    const { c, o } = await make({ feePaidAt: new Date() });
    const r = await removeUnpaidOnboarding(o.id);
    expect(r.ok).toBe(false);
    expect(await db.client.count({ where: { id: c.id } })).toBe(1);
  });

  it("refuses when the client has an invoice", async () => {
    const { c, o } = await make();
    await db.invoice.create({ data: { clientId: c.id, stripeInvoiceId: "in_standin", kind: "ONBOARDING", status: "open", subtotalCents: 35000, totalCents: 35000, periodStart: new Date(), periodEnd: new Date() } });
    expect((await removeUnpaidOnboarding(o.id)).ok).toBe(false);
    expect(await db.client.count({ where: { id: c.id } })).toBe(1);
  });

  it("is Owner-only: an Admin is refused", async () => {
    const { c, o } = await make();
    as("ADMIN");
    const r = await removeUnpaidOnboarding(o.id);
    expect(r.ok).toBe(false);
    expect(await db.client.count({ where: { id: c.id } })).toBe(1);
  });
});
