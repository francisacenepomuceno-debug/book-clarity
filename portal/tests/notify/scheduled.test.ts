import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { parseBulkCsv } from "@/notify/bulk";
import { cancelScheduled, easternToDate, runDueBulk, scheduleBulk } from "@/notify/scheduled";
import { resetDb } from "../helpers/db";

const ghl = vi.hoisted(() => ({ configured: true, upsert: vi.fn(async () => "ct_1"), send: vi.fn(async (_m: unknown) => "msg"), ensure: vi.fn(async (id: string) => id) }));
vi.mock("@/ghl/client", () => ({ ghlConfigured: () => ghl.configured, ghlUpsertContact: ghl.upsert, ghlSendMessage: ghl.send, ghlEnsureContactEmail: ghl.ensure, GhlError: class extends Error {} }));
vi.mock("@/stripe/client", () => ({ getStripe: () => ({ subscriptions: { retrieve: async (id: string) => ({ id, status: "active" }) } }) }));

const rows = () => parseBulkCsv("Email,Subject,Email text\npat@acme.test,Hi,Body\nsam@acme.test,Hi,Body").rows;
const PAST = new Date("2026-12-24T14:00:00Z");

beforeEach(async () => {
  await resetDb();
  ghl.configured = true;
  ghl.send.mockReset().mockResolvedValue("msg");
  ghl.upsert.mockReset().mockResolvedValue("ct_1");
  await db.user.create({ data: { id: "owner1", email: "owner1@bc.test", name: "owner1", role: "OWNER" } });
  await db.client.create({ data: { id: "c_pat", name: "Pat Roe", email: "pat@acme.test", status: "CURRENT", stripeCustomerId: "cus_pat" } });
  await db.client.create({ data: { id: "c_sam", name: "Sam Lee", email: "sam@acme.test", status: "CURRENT", stripeCustomerId: "cus_sam" } });
});

describe("Eastern time", () => {
  it("reads winter and summer Eastern times as the right UTC moments", () => {
    expect(easternToDate("2026-12-24", "09:00")?.toISOString()).toBe("2026-12-24T14:00:00.000Z");
    expect(easternToDate("2027-07-01", "09:00")?.toISOString()).toBe("2027-07-01T13:00:00.000Z");
    expect(easternToDate("2027-03-14", "09:00")?.toISOString()).toBe("2027-03-14T13:00:00.000Z");
  });
  it("rejects dates and times that are not valid", () => {
    expect(easternToDate("", "09:00")).toBeNull();
    expect(easternToDate("2026-12-24", "9am")).toBeNull();
  });
});

describe("scheduling", () => {
  it("saves a batch for later and refuses past times and reused names", async () => {
    const now = new Date("2026-12-24T03:00:00Z");
    expect((await scheduleBulk("jan-test", rows(), new Date("2026-12-24T03:00:30Z"), "owner1", now)).ok).toBe(false);
    expect((await scheduleBulk("jan-test", rows(), PAST, "owner1", now)).ok).toBe(true);
    const again = await scheduleBulk("jan-test", rows(), PAST, "owner1", now);
    expect(again.ok).toBe(false);
    expect((await scheduleBulk("x", rows(), PAST, "owner1", now)).ok).toBe(false);
    expect(await db.auditLog.count({ where: { action: "bulk_message_scheduled" } })).toBe(1);
  });

  it("sends nothing before the time, everything at the time, and never twice", async () => {
    const now = new Date("2026-12-24T03:00:00Z");
    await scheduleBulk("jan-test", rows(), PAST, "owner1", now);
    expect(await runDueBulk({ now: new Date("2026-12-24T13:59:00Z") })).toBe(0);
    expect(ghl.send).not.toHaveBeenCalled();
    expect(await runDueBulk({ now: new Date("2026-12-24T14:01:00Z") })).toBe(1);
    expect(ghl.send).toHaveBeenCalledTimes(2);
    const b = await db.scheduledBulk.findUniqueOrThrow({ where: { batch: "jan-test" } });
    expect(b.status).toBe("DONE");
    expect(b.result).toMatchObject({ total: 2, sent: 2 });
    expect(await runDueBulk({ now: new Date("2026-12-24T14:16:00Z") })).toBe(0);
    expect(ghl.send).toHaveBeenCalledTimes(2);
  });

  it("does not send a cancelled batch", async () => {
    await scheduleBulk("jan-test", rows(), PAST, "owner1", new Date("2026-12-24T03:00:00Z"));
    const id = (await db.scheduledBulk.findFirstOrThrow()).id;
    expect(await cancelScheduled(id, "owner1")).toBe(true);
    await runDueBulk({ now: new Date("2026-12-24T14:01:00Z") });
    expect(ghl.send).not.toHaveBeenCalled();
    expect((await db.scheduledBulk.findUniqueOrThrow({ where: { id } })).status).toBe("CANCELLED");
  });

  it("waits, sends nothing and keeps the batch while client notices are off, then sends once they are on", async () => {
    await scheduleBulk("jan-test", rows(), PAST, "owner1", new Date("2026-12-24T03:00:00Z"));
    await db.setting.update({ where: { key: "launch" }, data: { value: { noticesOn: false, checks: {} } } });
    expect(await runDueBulk({ now: new Date("2026-12-24T14:01:00Z") })).toBe(0);
    expect(ghl.send).not.toHaveBeenCalled();
    const waiting = await db.scheduledBulk.findUniqueOrThrow({ where: { batch: "jan-test" } });
    expect(waiting.status).toBe("SCHEDULED");
    expect(JSON.stringify(waiting.result)).toMatch(/waiting/);
    await db.setting.update({ where: { key: "launch" }, data: { value: { noticesOn: true, checks: {} } } });
    expect(await runDueBulk({ now: new Date("2026-12-24T14:16:00Z") })).toBe(1);
    expect(ghl.send).toHaveBeenCalledTimes(2);
  });

  it("carries on at the next run when it runs out of time, without repeating anyone", async () => {
    await scheduleBulk("jan-test", rows(), PAST, "owner1", new Date("2026-12-24T03:00:00Z"));
    expect(await runDueBulk({ now: new Date("2026-12-24T14:01:00Z"), budgetMs: -1 })).toBe(0);
    expect(ghl.send).not.toHaveBeenCalled();
    expect((await db.scheduledBulk.findUniqueOrThrow({ where: { batch: "jan-test" } })).status).toBe("SCHEDULED");
    expect(await runDueBulk({ now: new Date("2026-12-24T14:16:00Z") })).toBe(1);
    expect(ghl.send).toHaveBeenCalledTimes(2);
  });

  it("skips a client who became onboarding after the batch was scheduled", async () => {
    await scheduleBulk("jan-test", rows(), PAST, "owner1", new Date("2026-12-24T03:00:00Z"));
    await db.client.update({ where: { id: "c_sam" }, data: { status: "ONBOARDING" } });
    await runDueBulk({ now: new Date("2026-12-24T14:01:00Z") });
    expect(ghl.send).toHaveBeenCalledTimes(1);
    expect((await db.scheduledBulk.findUniqueOrThrow({ where: { batch: "jan-test" } })).result).toMatchObject({ sent: 1, notSent: 1 });
  });

  it("picks a batch back up when its earlier run was cut off", async () => {
    await scheduleBulk("jan-test", rows(), PAST, "owner1", new Date("2026-12-24T03:00:00Z"));
    await db.scheduledBulk.update({ where: { batch: "jan-test" }, data: { status: "SENDING", startedAt: new Date("2026-12-24T14:01:00Z") } });
    expect(await runDueBulk({ now: new Date("2026-12-24T14:05:00Z") })).toBe(0);
    expect(await runDueBulk({ now: new Date("2026-12-24T14:20:00Z") })).toBe(1);
    expect(ghl.send).toHaveBeenCalledTimes(2);
  });
});
