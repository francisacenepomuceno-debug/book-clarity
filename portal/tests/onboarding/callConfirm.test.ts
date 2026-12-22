import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { syncOnboardingCalls } from "@/onboarding/callSync";
import { confirmCallHeld, markCallNoShow, recordCallHeldAfterTheFact } from "@/onboarding/callOutcome";
import { clientSentQuickbooksInvite, qbReminderDue, resolveQuickbooks, runQuickbooksReminders, sendQuickbooksInvite, sendQuickbooksInviteToClient } from "@/onboarding/quickbooks";
import { dueCallReminders, runCallReminders } from "@/onboarding/callReminders";
import { onboardingLink } from "@/onboarding/start";
import { nextStep } from "@/domain/onboarding";
import type { GhlCalendarEvent } from "@/ghl/client";
import { resetDb } from "../helpers/db";

const ghl = vi.hoisted(() => ({ upsert: vi.fn(), events: vi.fn() }));
vi.mock("@/ghl/client", () => ({ ghlConfigured: () => true, ghlUpsertContact: ghl.upsert, ghlSendMessage: vi.fn(), ghlCalendarEvents: ghl.events, GhlError: class extends Error {} }));
const sent = vi.hoisted(() => ({ list: [] as { key: string; subject?: string; sms?: string; to: string }[] }));
vi.mock("@/notify/send", () => ({
  sendNotice: vi.fn(async (n: { key: string; email?: { subject: string }; sms?: string; to: { email?: string | null } }) => {
    if (sent.list.some((x) => x.key === n.key)) return "DUPLICATE";
    sent.list.push({ key: n.key, subject: n.email?.subject, sms: n.sms, to: n.to.email ?? "" });
    return "SENT";
  }),
}));
const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const as = (role: string) => (sessionRef.current = { user: { id: "u1", email: "u@bc.test", name: "U", role, totpEnabled: true }, twoFactorVerified: true });

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const CAL = "cal8Vg4abcdEFGH";
const now = new Date("2026-12-10T15:00:00Z");
const start = new Date(now.getTime() + 3 * DAY);
const ev = (o: Partial<GhlCalendarEvent> = {}): GhlCalendarEvent => ({ id: "ev1", contactId: "ct_1", calendarId: CAL, startTime: start.toISOString(), appointmentStatus: "confirmed", ...o });

let id: string;
async function atCall() {
  const pkg = await db.package.create({ data: { name: "Growth", monthlyPriceCents: 65000, onboardingFeeCents: 0 } });
  const c = await db.client.create({ data: { name: "Jane Doe", email: "jane@acme.co", phone: "+15555550100", type: "DIRECT", packageId: pkg.id } });
  const o = await db.onboarding.create({ data: { clientId: c.id, packageId: pkg.id, details: {}, signedAt: now, feePaidAt: now, intakeAt: now } });
  return o.id;
}
const get = () => db.onboarding.findUniqueOrThrow({ where: { id } });

beforeEach(async () => {
  await resetDb();
  sent.list = [];
  ghl.upsert.mockReset().mockResolvedValue("ct_1");
  ghl.events.mockReset().mockResolvedValue([ev()]);
  await db.setting.create({ data: { key: "onboarding", value: { ghlCalendarId: CAL, quickbooksInviteEmail: "books@book-clarity.test", contractCopyEmail: "office@book-clarity.test", calendarUrl: "https://cal.test/book" } } });
  await db.user.create({ data: { id: "u1", email: "u@bc.test", name: "U", role: "OWNER" } });
  as("ADMIN");
  id = await atCall();
});

describe("after the call is booked", () => {
  it("emails the QuickBooks invite request once and is not done until the call is confirmed and QuickBooks is accepted", async () => {
    await syncOnboardingCalls({ now });
    await syncOnboardingCalls({ now });
    expect(sent.list.filter((n) => n.key.startsWith("onboarding-qbo-invite"))).toHaveLength(1);
    expect(sent.list[0].sms).toContain("books@book-clarity.test");
    let o = await get();
    expect(o).toMatchObject({ callBookedAt: now, completedAt: null });
    expect(o.quickbooksInviteEmailedAt).not.toBeNull();
    expect(nextStep(o, "DIRECT")).toBe("held");
    // The call hasn't happened yet.
    expect((await confirmCallHeld(id, now)).ok).toBe(false);
    const after = new Date(start.getTime() + HOUR);
    expect((await confirmCallHeld(id, after)).ok).toBe(true);
    o = await get();
    expect(o).toMatchObject({ callHeldById: "u1", completedAt: null });
    expect(nextStep(o, "DIRECT")).toBe("quickbooks");
    expect((await resolveQuickbooks(id, "ACCEPTED", after)).ok).toBe(true);
    expect(await get()).toMatchObject({ completedAt: after, quickbooksDoneKind: "ACCEPTED", quickbooksDoneById: "u1" });
  });

  it("works in either order: QuickBooks accepted before the call is held", async () => {
    await syncOnboardingCalls({ now });
    expect((await resolveQuickbooks(id, "SKIPPED", now)).ok).toBe(true);
    expect((await get()).completedAt).toBeNull();
    expect((await confirmCallHeld(id, new Date(start.getTime() + HOUR))).ok).toBe(true);
    expect(await get()).toMatchObject({ quickbooksDoneKind: "SKIPPED" });
    expect((await get()).completedAt).not.toBeNull();
  });

  it("only Admins, Owners and the Super Admin can confirm; a Viewer can't", async () => {
    await syncOnboardingCalls({ now });
    const after = new Date(start.getTime() + HOUR);
    as("VIEWER");
    expect((await confirmCallHeld(id, after)).ok).toBe(false);
    expect((await markCallNoShow(id, after)).ok).toBe(false);
    expect((await resolveQuickbooks(id, "ACCEPTED", after)).ok).toBe(false);
    for (const role of ["ADMIN", "OWNER", "SUPER_ADMIN"]) {
      as(role);
      await db.onboarding.update({ where: { id }, data: { callHeldAt: null, quickbooksDoneAt: null, quickbooksDoneKind: null, completedAt: null } });
      expect((await confirmCallHeld(id, after)).ok, role).toBe(true);
      expect((await resolveQuickbooks(id, "ACCEPTED", after)).ok, role).toBe(true);
    }
  });

  it("a call cancelled before it happens sends the client back to booking", async () => {
    await syncOnboardingCalls({ now });
    ghl.events.mockResolvedValue([ev({ appointmentStatus: "cancelled" })]);
    await syncOnboardingCalls({ now });
    expect(nextStep(await get(), "DIRECT")).toBe("call");
  });
});

describe("no show", () => {
  it("sends a reschedule email and text right away, drops the booking, and ignores that appointment afterwards", async () => {
    await syncOnboardingCalls({ now });
    const after = new Date(start.getTime() + HOUR);
    expect((await markCallNoShow(id, now)).ok).toBe(false); // not before the call
    expect(await markCallNoShow(id, after)).toEqual({ ok: true, noticeSent: true });
    const o = await get();
    expect(o).toMatchObject({ callBookedAt: null, callStartsAt: null, noShowCount: 1, noShowEventIds: ["ev1"], completedAt: null });
    expect(nextStep(o, "DIRECT")).toBe("call");
    const n = sent.list.find((x) => x.key === `onboarding-noshow:${id}:1`)!;
    expect(n.subject).toMatch(/reschedule/i);
    expect(n.sms).toContain(onboardingLink(id).split("/onboard/")[1]);
    // The missed appointment is still on the calendar: it must not count as a new booking.
    await syncOnboardingCalls({ now: after });
    expect((await get()).callBookedAt).toBeNull();
    // A new booking does.
    const next = new Date(after.getTime() + 2 * DAY);
    ghl.events.mockResolvedValue([ev(), ev({ id: "ev2", startTime: next.toISOString() })]);
    await syncOnboardingCalls({ now: after });
    expect(await get()).toMatchObject({ callEventId: "ev2", callBookedAt: after });
  });
});

describe("call reminders", () => {
  it("picks the right reminders for how far away the call is", () => {
    const labels = (ms: number) => dueCallReminders(ms).map((r) => r.label);
    expect(labels(7 * DAY - HOUR)).toEqual(["1w"]);
    expect(labels(3 * DAY)).toEqual([]);
    expect(labels(DAY - HOUR)).toEqual(["1d"]);
    expect(labels(70 * 60_000)).toEqual(["1h"]);
    expect(labels(50 * 60_000)).toEqual(["1h"]);
    expect(labels(20 * 60_000)).toEqual(["10m"]);
    expect(labels(5 * 60_000)).toEqual(["10m"]);
    expect(labels(0)).toEqual([]);
    expect(labels(2 * HOUR)).toEqual([]);
  });

  it("sends each reminder once by email and text, only for a booked call that hasn't happened", async () => {
    await syncOnboardingCalls({ now });
    const at = (msBefore: number) => new Date(start.getTime() - msBefore);
    expect(await runCallReminders(at(2 * DAY))).toBe(0);
    expect(await runCallReminders(at(DAY - HOUR))).toBe(1);
    expect(await runCallReminders(at(DAY - HOUR))).toBe(0);
    expect(await runCallReminders(at(55 * 60_000))).toBe(1);
    expect(await runCallReminders(at(18 * 60_000))).toBe(1);
    const keys = sent.list.filter((n) => n.key.startsWith("onboarding-call-reminder")).map((n) => n.key.split(":").pop());
    expect(keys).toEqual(["1d", "1h", "10m"]);
    expect(sent.list.find((n) => n.key.endsWith(":10m"))!.sms).toMatch(/onboarding call/);
    // After the team confirmed the call, nothing more.
    await db.onboarding.update({ where: { id }, data: { callHeldAt: new Date() } });
    expect(await runCallReminders(at(5 * 60_000))).toBe(0);
  });

  it("a rescheduled call gets its own reminders", async () => {
    await syncOnboardingCalls({ now });
    await runCallReminders(new Date(start.getTime() - 5 * 60_000));
    const moved = new Date(start.getTime() + 2 * DAY);
    ghl.events.mockResolvedValue([ev({ startTime: moved.toISOString() })]);
    await syncOnboardingCalls({ now });
    expect(await runCallReminders(new Date(moved.getTime() - 5 * 60_000))).toBe(1);
  });
});

describe("QuickBooks invite", () => {
  it("the client's 'I've sent it' tells the office once; reminders go every 3 days until then", async () => {
    await syncOnboardingCalls({ now });
    expect(qbReminderDue(2 * DAY)).toBe(0);
    expect(qbReminderDue(3 * DAY)).toBe(1);
    expect(qbReminderDue(7 * DAY)).toBe(2);
    const emailed = (await get()).quickbooksInviteEmailedAt!.getTime();
    expect(await runQuickbooksReminders(new Date(emailed + 2 * DAY))).toBe(0);
    expect(await runQuickbooksReminders(new Date(emailed + 3 * DAY))).toBe(1);
    expect(await runQuickbooksReminders(new Date(emailed + 3 * DAY))).toBe(0);
    const token = onboardingLink(id).split("/onboard/")[1];
    expect((await clientSentQuickbooksInvite(token, now)).ok).toBe(true);
    expect((await clientSentQuickbooksInvite(token, now)).ok).toBe(true);
    expect(sent.list.filter((n) => n.key === `onboarding-qbo-sent-staff:${id}`)).toHaveLength(1);
    expect(sent.list.find((n) => n.key === `onboarding-qbo-sent-staff:${id}`)!.to).toBe("office@book-clarity.test");
    expect(await runQuickbooksReminders(new Date(emailed + 9 * DAY))).toBe(0);
  });

  it("sends nothing without the QuickBooks login email set, and not before the call is booked", async () => {
    await db.setting.update({ where: { key: "onboarding" }, data: { value: { ghlCalendarId: CAL } } });
    expect(await sendQuickbooksInvite(id)).toBe("NONE");
    const token = onboardingLink(id).split("/onboard/")[1];
    expect((await clientSentQuickbooksInvite(token, now)).ok).toBe(false);
  });
});

describe("QuickBooks invite request to any client", () => {
  it("emails and texts an existing client, each click a new message; Admin and up only; needs the QuickBooks email set", async () => {
    const clientId = (await get() && (await db.onboarding.findUniqueOrThrow({ where: { id } })).clientId);
    as("VIEWER");
    expect((await sendQuickbooksInviteToClient(clientId)).ok).toBe(false);
    as("ADMIN");
    const r = await sendQuickbooksInviteToClient(clientId);
    expect(r).toEqual({ ok: true, sentTo: "jane@acme.co and +15555550100" });
    const n = sent.list.find((x) => x.key.startsWith(`qbo-invite-request:${clientId}:`))!;
    expect(n.subject).toMatch(/QuickBooks/);
    expect(n.sms).toContain("books@book-clarity.test");
    await sendQuickbooksInviteToClient(clientId);
    expect(sent.list.filter((x) => x.key.startsWith("qbo-invite-request:"))).toHaveLength(2);
    expect(await db.auditLog.count({ where: { action: "quickbooks_invite_requested" } })).toBe(2);
    await db.setting.update({ where: { key: "onboarding" }, data: { value: { ghlCalendarId: CAL } } });
    expect((await sendQuickbooksInviteToClient(clientId)).ok).toBe(false);
  });
});

describe("a client onboarded before the QuickBooks step (LEGACY)", () => {
  const legacy = async () => {
    await db.onboarding.update({ where: { id }, data: { callBookedAt: now, callHeldAt: now, quickbooksDoneAt: now, quickbooksDoneKind: "LEGACY", completedAt: now } });
    return (await get()).clientId;
  };

  it("remembers the invite request, then lets staff record that it was accepted (and stays done)", async () => {
    const clientId = await legacy();
    expect((await get()).quickbooksInviteEmailedAt).toBeNull();
    expect((await sendQuickbooksInviteToClient(clientId)).ok).toBe(true);
    expect((await get()).quickbooksInviteEmailedAt).not.toBeNull();
    expect((await resolveQuickbooks(id, "ACCEPTED", now)).ok).toBe(true);
    const o = await get();
    expect(o).toMatchObject({ quickbooksDoneKind: "ACCEPTED" });
    expect(o.completedAt).not.toBeNull();
    expect(await db.auditLog.count({ where: { action: "onboarding_quickbooks_accepted", entityId: id } })).toBe(1);
    // Once recorded, it can't be changed again.
    expect((await resolveQuickbooks(id, "SKIPPED", now)).ok).toBe(false);
  });

  it("sends no reminders for it", async () => {
    const clientId = await legacy();
    await sendQuickbooksInviteToClient(clientId);
    sent.list = [];
    expect(await runQuickbooksReminders(new Date(Date.now() + 10 * DAY))).toBe(0);
  });
});

describe("recording a call as held after the fact", () => {
  const finishByHand = () => db.onboarding.update({ where: { id }, data: { callBookedAt: now, callStatus: "cancelled", quickbooksDoneAt: now, quickbooksDoneKind: "ACCEPTED", completedAt: now } });

  it("logs who confirmed it for a Done client nobody confirmed; Admin and up; only once", async () => {
    await finishByHand();
    as("VIEWER");
    expect((await recordCallHeldAfterTheFact(id, now)).ok).toBe(false);
    as("ADMIN");
    expect((await recordCallHeldAfterTheFact(id, now)).ok).toBe(true);
    const o = await get();
    expect(o.callHeldAt).not.toBeNull();
    expect(o.callHeldById).toBe("u1");
    expect(o.completedAt).not.toBeNull();
    const log = await db.auditLog.findMany({ where: { action: "onboarding_call_held", entityId: id } });
    expect(log).toHaveLength(1);
    expect((log[0].after as { recordedAfterTheFact?: boolean }).recordedAfterTheFact).toBe(true);
    expect((await recordCallHeldAfterTheFact(id, now)).ok).toBe(false);
  });

  it("keeps an earlier held date and refuses an onboarding that isn't finished", async () => {
    expect((await recordCallHeldAfterTheFact(id, now)).ok).toBe(false);
    const earlier = new Date("2026-12-01T10:00:00Z");
    await finishByHand();
    await db.onboarding.update({ where: { id }, data: { callHeldAt: earlier } });
    expect((await recordCallHeldAfterTheFact(id, now)).ok).toBe(true);
    expect((await get()).callHeldAt?.getTime()).toBe(earlier.getTime());
  });
});

describe("no show when the call didn't push through for a client already Done", () => {
  it("reopens a Done client nobody confirmed, emails the reschedule link, and finishes again once the new call is held", async () => {
    await db.onboarding.update({ where: { id }, data: { callBookedAt: now, callHeldAt: now, quickbooksDoneAt: now, quickbooksDoneKind: "LEGACY", completedAt: now, callEventId: "ev1", callStartsAt: start, callStatus: "booked" } });
    const after = new Date(start.getTime() + HOUR);
    expect(await markCallNoShow(id, after)).toEqual({ ok: true, noticeSent: true });
    const o = await get();
    expect(o).toMatchObject({ callBookedAt: null, callHeldAt: null, completedAt: null, noShowCount: 1, noShowEventIds: ["ev1"], quickbooksDoneKind: "LEGACY" });
    expect(nextStep(o, "DIRECT")).toBe("call");
    expect(sent.list.find((x) => x.key === `onboarding-noshow:${id}:1`)?.subject).toMatch(/reschedule/i);
    expect(await db.auditLog.count({ where: { action: "onboarding_call_no_show", entityId: id } })).toBe(1);
    // The client rebooks; once staff confirm that call took place they are Done again (QuickBooks was already settled).
    const next = new Date(after.getTime() + 2 * DAY);
    ghl.events.mockResolvedValue([ev(), ev({ id: "ev2", startTime: next.toISOString() })]);
    await syncOnboardingCalls({ now: after });
    expect(nextStep(await get(), "DIRECT")).toBe("held");
    expect((await confirmCallHeld(id, new Date(next.getTime() + HOUR))).ok).toBe(true);
    expect((await get()).completedAt).not.toBeNull();
  });

  it("refuses once someone confirmed the call, or before the client reached the call", async () => {
    await db.onboarding.update({ where: { id }, data: { callBookedAt: now, callHeldAt: now, callHeldById: "u1", quickbooksDoneAt: now, quickbooksDoneKind: "ACCEPTED", completedAt: now } });
    expect((await markCallNoShow(id, now)).ok).toBe(false);
    await db.onboarding.update({ where: { id }, data: { callHeldById: null, callHeldAt: null, completedAt: null, callBookedAt: null, quickbooksDoneAt: null, quickbooksDoneKind: null, intakeAt: null } });
    expect((await markCallNoShow(id, now)).ok).toBe(false);
  });

  it("works at the booking step too (a call that never made it into the portal) and still sends the link", async () => {
    expect(nextStep(await get(), "DIRECT")).toBe("call");
    expect(await markCallNoShow(id, now)).toEqual({ ok: true, noticeSent: true });
    expect((await get()).noShowCount).toBe(1);
  });
});
