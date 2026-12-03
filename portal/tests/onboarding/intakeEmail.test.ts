import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { sendIntakeEmailIfNext } from "@/onboarding/intakeEmail";
import { resetDb } from "../helpers/db";

async function make(type: "DIRECT" | "ACE", progress: Record<string, unknown>) {
  const c = await db.client.create({ data: { name: "Acme", email: "a@acme.co", type } });
  const o = await db.onboarding.create({ data: { clientId: c.id, packageId: null, details: { x: 1 }, ...progress } });
  return o.id;
}
const rows = () => db.notification.findMany({ where: { kind: "onboarding-intake" } });

beforeEach(async () => {
  await resetDb();
});

describe("intake form email", () => {
  it("is sent once, when intake is the next step", async () => {
    const id = await make("ACE", { signedAt: new Date() });
    await sendIntakeEmailIfNext(id);
    await sendIntakeEmailIfNext(id);
    const n = await rows();
    expect(n).toHaveLength(1);
    expect(n[0].key).toBe(`onboarding-intake:${id}`);
    expect(n[0].to).toContain("a@acme.co");
  });

  it("waits for the fee on a Direct client, then sends once it is submitted", async () => {
    const id = await make("DIRECT", { signedAt: new Date() });
    await db.onboarding.update({ where: { id }, data: { packageId: (await db.package.create({ data: { name: "G", monthlyPriceCents: 1, onboardingFeeCents: 1, stripePriceId: "p" } })).id } });
    await sendIntakeEmailIfNext(id);
    expect(await rows()).toHaveLength(0);
    await db.onboarding.update({ where: { id }, data: { feeSubmittedAt: new Date() } });
    await sendIntakeEmailIfNext(id);
    expect(await rows()).toHaveLength(1);
  });

  it("does nothing before signing or once the intake is already done", async () => {
    await sendIntakeEmailIfNext(await make("ACE", {}));
    await sendIntakeEmailIfNext(await make("ACE", { signedAt: new Date(), intakeAt: new Date() }));
    expect(await rows()).toHaveLength(0);
  });
});
