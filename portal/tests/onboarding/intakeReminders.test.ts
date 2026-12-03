import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { intakeReminderDue, runOnboardingReminders } from "@/onboarding/reminders";
import { sendIntakeEmailIfNext } from "@/onboarding/intakeEmail";
import { resetDb } from "../helpers/db";

const ghl = vi.hoisted(() => ({ upsert: vi.fn(), send: vi.fn() }));
vi.mock("@/ghl/client", () => ({ ghlConfigured: () => true, ghlUpsertContact: ghl.upsert, ghlSendMessage: ghl.send, GhlError: class extends Error {} }));

const DAY = 86400_000;
const t0 = new Date("2026-12-01T14:00:00Z");
const at = (days: number) => new Date(t0.getTime() + days * DAY);
let id = "";
const reminders = () => db.notification.findMany({ where: { kind: "onboarding-intake-reminder" }, orderBy: { key: "asc" } });

beforeEach(async () => {
  await resetDb();
  ghl.upsert.mockReset().mockResolvedValue("ct");
  ghl.send.mockReset().mockResolvedValue("m");
  await db.setting.upsert({ where: { key: "notices_enabled" }, update: { value: "true" }, create: { key: "notices_enabled", value: "true" } }).catch(() => {});
  const c = await db.client.create({ data: { name: "Acme", email: "a@acme.co", type: "ACE" } });
  const o = await db.onboarding.create({ data: { clientId: c.id, details: { x: 1 }, signedAt: t0, lastProgressAt: t0 } });
  id = o.id;
});

describe("intake reminder schedule", () => {
  it("is due 1 day after the first email, then every 3 days", () => {
    expect(intakeReminderDue(0)).toBe(0);
    expect(intakeReminderDue(10 * 3600_000)).toBe(0);
    expect(intakeReminderDue(1 * DAY)).toBe(1);
    expect(intakeReminderDue(3.5 * DAY)).toBe(1);
    expect(intakeReminderDue(4 * DAY)).toBe(2);
    expect(intakeReminderDue(7 * DAY)).toBe(3);
  });
});

describe("daily intake reminders", () => {
  it("send on day 1, 4, 7 … from the first intake email, once each, until the intake is done", async () => {
    await db.notification.create({ data: { key: `onboarding-intake:${id}`, kind: "onboarding-intake", status: "SENT", sentAt: t0 } });
    await runOnboardingReminders(at(0.5));
    expect(await reminders()).toHaveLength(0);
    await runOnboardingReminders(at(1));
    await runOnboardingReminders(at(1)); // same day again: nothing new
    await runOnboardingReminders(at(3));
    expect((await reminders()).map((n) => n.key)).toEqual([`onboarding-intake-reminder:${id}:1`]);
    await runOnboardingReminders(at(4));
    await runOnboardingReminders(at(7));
    expect((await reminders()).map((n) => n.key)).toEqual([1, 2, 3].map((n) => `onboarding-intake-reminder:${id}:${n}`));
    await db.onboarding.update({ where: { id }, data: { intakeAt: at(7.5) } });
    await runOnboardingReminders(at(10));
    expect(await reminders()).toHaveLength(3);
  });

  it("counts from when the client reached the step if no intake email was ever sent", async () => {
    await runOnboardingReminders(at(1));
    expect(await reminders()).toHaveLength(1);
  });

  it("leaves clients who are not at the intake step alone", async () => {
    await db.onboarding.update({ where: { id }, data: { signedAt: null } });
    await runOnboardingReminders(at(5));
    expect(await reminders()).toHaveLength(0);
  });
});

void sendIntakeEmailIfNext;
