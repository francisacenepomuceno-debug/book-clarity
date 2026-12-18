import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { addClientFromStripe } from "@/onboarding/fromStripe";
import { onSubscriptionChanged } from "@/stripe/handlers/subscription";
import { listOnboardings } from "@/onboarding/overview";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const sent = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock("@/notify/send", () => ({ sendNotice: vi.fn(async (n: { key: string }) => { sent.list.push(n.key); return "SENT"; }) }));
const stripeRef: { current: unknown } = { current: null };
vi.mock("@/stripe/client", () => ({ getStripe: () => stripeRef.current }));
const as = (role: string) => (sessionRef.current = { user: { id: "u1", email: "j@x.co", name: "Jose", role, totpEnabled: true }, twoFactorVerified: true });

const fakeStripe = (customer: Record<string, unknown> | Error) => ({
  customers: { retrieve: vi.fn(async () => { if (customer instanceof Error) throw customer; return customer; }) },
  subscriptions: { list: vi.fn(async () => ({ data: [] })) },
  subscriptionSchedules: { list: vi.fn(async () => ({ data: [{ status: "not_started", phases: [{ items: [{ price: "price_ess" }, { price: "price_fee" }] }] }] })) },
  prices: { retrieve: vi.fn(async (id: string) => ({ id, product: { name: id === "price_ess" ? "Essential Package" : "3% Credit Card Fee" } })) },
});
const CUS = { id: "cus_ABC123", name: "Corey Crouch - ProCraft Services", email: "Corey@Example.com", phone: "+15550001111" };

beforeEach(async () => {
  await resetDb();
  sent.list = [];
  as("OWNER");
  await db.package.create({ data: { name: "Essentials", monthlyPriceCents: 40000, onboardingFeeCents: 40000, stripePriceId: "price_ess" } });
  stripeRef.current = fakeStripe(CUS);
});

describe("adding a client from Stripe", () => {
  it("creates the client linked to the Stripe customer with the scheduled package, in the pipeline as Not started, and sends nothing", async () => {
    const r = await addClientFromStripe("cus_ABC123");
    expect(r).toMatchObject({ ok: true, name: "Corey Crouch - ProCraft Services" });
    const c = await db.client.findFirstOrThrow({ where: { stripeCustomerId: "cus_ABC123" }, include: { package: true } });
    expect(c).toMatchObject({ email: "corey@example.com", phone: "+15550001111", type: "DIRECT", status: "ONBOARDING" });
    expect(c.package?.name).toBe("Essentials");
    const rows = await listOnboardings();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ notStarted: true, addedManually: true });
    expect(sent.list).toEqual([]);
  });

  it("the subscription that starts later attaches to the same client (no second record)", async () => {
    await addClientFromStripe("cus_ABC123");
    await onSubscriptionChanged({ id: "sub_new", customer: "cus_ABC123", status: "active", items: { data: [] } } as never, false);
    expect(await db.client.count()).toBe(1);
    expect((await db.client.findFirstOrThrow()).stripeSubscriptionId).toBe("sub_new");
  });

  it("refuses a customer that is already a client, a bad ID, a missing or deleted customer", async () => {
    expect((await addClientFromStripe("cus_ABC123")).ok).toBe(true);
    expect(await addClientFromStripe("cus_ABC123")).toMatchObject({ ok: false });
    expect(await addClientFromStripe("not-an-id")).toMatchObject({ ok: false });
    stripeRef.current = fakeStripe(new Error("No such customer"));
    expect(await addClientFromStripe("cus_MISSING")).toMatchObject({ ok: false, error: "Stripe has no customer with that ID." });
    stripeRef.current = fakeStripe({ id: "cus_DEL", deleted: true });
    expect(await addClientFromStripe("cus_DEL")).toMatchObject({ ok: false });
    expect(await db.client.count()).toBe(1);
  });

  it("only Owners and the Super Admin can add one", async () => {
    as("ADMIN");
    expect(await addClientFromStripe("cus_ABC123")).toMatchObject({ ok: false });
    expect(await db.client.count()).toBe(0);
  });
});
