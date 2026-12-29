import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { assignOnboardingOwner, notifyOwnerIntakeSubmitted, runOwnerStuckAlerts } from "@/onboarding/owner";
import { saveOnboardingSettings, getOnboardingSettings } from "@/settings/onboarding";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));

// Record what would be emailed instead of calling GHL. `result` lets a test pretend notices are off.
const sent: { key: string; kind: string; to: { name: string; email?: string | null }; subject: string; html: string }[] = [];
let result: "SENT" | "SKIPPED" = "SENT";
vi.mock("@/notify/send", () => ({
  sendNotice: async (n: { key: string; kind: string; to: { name: string; email?: string | null }; email?: { subject: string; html: string } }) => {
    sent.push({ key: n.key, kind: n.kind, to: n.to, subject: n.email?.subject ?? "", html: n.email?.html ?? "" });
    return result;
  },
}));

const DAY = 86400_000;
const NOW = new Date("2026-12-24T14:00:00Z");

async function user(name: string, role: "ADMIN" | "OWNER" | "SUPER_ADMIN" | "VIEWER") {
  return db.user.create({ data: { name, email: `${name.toLowerCase()}@bc.test`, role } });
}
async function ob(name: string, daysQuiet: number, extra: Record<string, unknown> = {}) {
  const c = await db.client.create({ data: { name, email: `${name.toLowerCase().replace(/\W/g, "")}@client.test`, type: "ACE" } });
  const o = await db.onboarding.create({ data: { clientId: c.id, clientStartedAt: new Date(NOW.getTime() - 30 * DAY), lastProgressAt: new Date(NOW.getTime() - daysQuiet * DAY), ...extra } });
  return o.id;
}
const asOwnerRole = (role: string) => { sessionRef.current = { user: { id: "u-actor", email: "x@y.co", name: "X", role, totpEnabled: true }, twoFactorVerified: true }; };

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
  result = "SENT";
  asOwnerRole("OWNER");
});

describe("assigning an onboarding owner", () => {
  it("sets and clears the owner, and records who did it", async () => {
    const alex = await user("Alex", "ADMIN");
    const id = await ob("Acme", 0);
    expect((await assignOnboardingOwner(id, alex.id)).ok).toBe(true);
    expect((await db.onboarding.findUniqueOrThrow({ where: { id } })).ownerUserId).toBe(alex.id);
    expect((await assignOnboardingOwner(id, null)).ok).toBe(true);
    expect((await db.onboarding.findUniqueOrThrow({ where: { id } })).ownerUserId).toBeNull();
    expect(await db.auditLog.count({ where: { action: "onboarding_owner_set", entityId: id } })).toBe(2);
  });

  it("can set the owner on a finished onboarding too", async () => {
    const alex = await user("Alex", "ADMIN");
    const id = await ob("Acme", 0, { completedAt: new Date() });
    expect((await assignOnboardingOwner(id, alex.id)).ok).toBe(true);
    expect((await db.onboarding.findUniqueOrThrow({ where: { id } })).ownerUserId).toBe(alex.id);
  });

  it("only accepts a team member who can manage onboarding", async () => {
    const viewer = await user("Vera", "VIEWER");
    const id = await ob("Acme", 0);
    expect((await assignOnboardingOwner(id, viewer.id)).ok).toBe(false);
    expect((await assignOnboardingOwner(id, "no-such-user")).ok).toBe(false);
  });

  it("is refused for someone who can't manage onboarding", async () => {
    const alex = await user("Alex", "ADMIN");
    const id = await ob("Acme", 0);
    asOwnerRole("VIEWER");
    expect((await assignOnboardingOwner(id, alex.id)).ok).toBe(false);
    expect((await db.onboarding.findUniqueOrThrow({ where: { id } })).ownerUserId).toBeNull();
  });
});

describe("intake submitted alert", () => {
  it("goes to the owner only, once, and never to the client", async () => {
    const rochelle = await user("Rochelle", "ADMIN");
    const id = await ob("Acme", 0, { ownerUserId: rochelle.id });
    await notifyOwnerIntakeSubmitted(id);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ key: `intake-owner-staff:${id}`, kind: "intake-owner-staff" });
    expect(sent[0].to.email).toBe("rochelle@bc.test");
    expect(sent[0].subject).toBe("Intake submitted: Acme");
  });

  it("falls back to the default owner, and sends nothing when there is neither", async () => {
    const alex = await user("Alex", "ADMIN");
    const id = await ob("Acme", 0);
    await notifyOwnerIntakeSubmitted(id);
    expect(sent).toHaveLength(0);
    await saveOnboardingSettings({ ...(await getOnboardingSettings()), defaultOwnerUserId: alex.id });
    await notifyOwnerIntakeSubmitted(id);
    expect(sent.map((s) => s.to.email)).toEqual(["alex@bc.test"]);
  });
});

describe("stuck client alerts", () => {
  it("sends each owner one email listing only their stuck clients, then marks them as told", async () => {
    const alex = await user("Alex", "ADMIN");
    const rochelle = await user("Rochelle", "ADMIN");
    const a1 = await ob("Alpha Co", 5, { ownerUserId: alex.id });
    const a2 = await ob("Beta Co", 9, { ownerUserId: alex.id });
    await ob("Gamma Co", 4, { ownerUserId: rochelle.id });
    await ob("Fresh Co", 1, { ownerUserId: alex.id });
    const r = await runOwnerStuckAlerts(NOW);
    expect(r).toEqual({ owners: 2, clients: 3 });
    expect(sent).toHaveLength(2);
    const toAlex = sent.find((s) => s.to.email === "alex@bc.test")!;
    expect(toAlex.subject).toBe("2 onboarding clients need a nudge");
    expect(toAlex.html).toContain("Alpha Co");
    expect(toAlex.html).toContain("Beta Co");
    expect(toAlex.html).not.toContain("Gamma Co");
    expect(toAlex.html).not.toContain("Fresh Co");
    for (const id of [a1, a2]) expect((await db.onboarding.findUniqueOrThrow({ where: { id } })).stuckAlertedAt).not.toBeNull();
  });

  it("doesn't repeat itself the next day, but tells the owner again after the client moves and stalls", async () => {
    const alex = await user("Alex", "ADMIN");
    const id = await ob("Alpha Co", 5, { ownerUserId: alex.id });
    await runOwnerStuckAlerts(NOW);
    await runOwnerStuckAlerts(new Date(NOW.getTime() + DAY));
    expect(sent).toHaveLength(1);
    await db.onboarding.update({ where: { id }, data: { lastProgressAt: new Date(NOW.getTime() + 2 * DAY) } });
    await runOwnerStuckAlerts(new Date(NOW.getTime() + 8 * DAY));
    expect(sent).toHaveLength(2);
  });

  it("leaves out finished, ended, not-started and owner-less clients", async () => {
    const alex = await user("Alex", "ADMIN");
    await ob("Done Co", 9, { ownerUserId: alex.id, completedAt: new Date() });
    await ob("Manual Co", 9, { ownerUserId: alex.id, addedManually: true, clientStartedAt: null });
    await ob("Nobody Co", 9);
    const ended = await ob("Ended Co", 9, { ownerUserId: alex.id });
    await db.client.updateMany({ where: { onboarding: { id: ended } }, data: { endedAt: NOW } });
    expect(await runOwnerStuckAlerts(NOW)).toEqual({ owners: 0, clients: 0 });
    expect(sent).toHaveLength(0);
  });

  it("uses the default owner for clients with none, and doesn't mark anyone when the email didn't go out", async () => {
    const alex = await user("Alex", "ADMIN");
    await saveOnboardingSettings({ ...(await getOnboardingSettings()), defaultOwnerUserId: alex.id });
    const id = await ob("Alpha Co", 5);
    result = "SKIPPED";
    expect(await runOwnerStuckAlerts(NOW)).toEqual({ owners: 0, clients: 0 });
    expect((await db.onboarding.findUniqueOrThrow({ where: { id } })).stuckAlertedAt).toBeNull();
    result = "SENT";
    expect(await runOwnerStuckAlerts(new Date(NOW.getTime() + DAY))).toEqual({ owners: 1, clients: 1 });
  });
});

describe("default owner setting", () => {
  it("must be a team member who can manage onboarding", async () => {
    asOwnerRole("SUPER_ADMIN");
    const viewer = await user("Vera", "VIEWER");
    const alex = await user("Alex", "ADMIN");
    const base = await getOnboardingSettings();
    expect((await saveOnboardingSettings({ ...base, defaultOwnerUserId: viewer.id })).ok).toBe(false);
    expect((await saveOnboardingSettings({ ...base, defaultOwnerUserId: "nope" })).ok).toBe(false);
    expect((await saveOnboardingSettings({ ...base, defaultOwnerUserId: alex.id })).ok).toBe(true);
    expect((await getOnboardingSettings()).defaultOwnerUserId).toBe(alex.id);
  });
});
