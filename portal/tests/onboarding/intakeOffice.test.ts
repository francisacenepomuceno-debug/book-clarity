import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resendIntakeToOffice } from "@/onboarding/steps";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));

async function make(progress: Record<string, unknown>) {
  const c = await db.client.create({ data: { name: "Acme", email: "a@acme.co", type: "ACE" } });
  return (await db.onboarding.create({ data: { clientId: c.id, packageId: null, details: { x: 1 }, signedAt: new Date(), ...progress } })).id;
}

beforeEach(async () => {
  await resetDb();
  sessionRef.current = { user: { id: "u1", email: "u@x.co", name: "U", role: "OWNER", totpEnabled: true }, twoFactorVerified: true };
});

describe("resend intake answers to the office", () => {
  it("refuses until the client has submitted the form", async () => {
    expect((await resendIntakeToOffice(await make({}))).ok).toBe(false);
  });

  it("records a fresh notice to the office address each time, with the answers", async () => {
    const id = await make({ intakeAt: new Date(), intake: [{ question: "Industry", answer: "Retail" }] });
    await resendIntakeToOffice(id);
    await resendIntakeToOffice(id);
    const rows = await db.notification.findMany({ where: { kind: "intake-submitted-staff" } });
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).toContain("info@book-clarity.com");
  });
});
