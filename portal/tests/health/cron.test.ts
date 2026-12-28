import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { alertCronHealth, checkCronHealth, CRON_JOBS, failedStepsOf, recordCronRun, runCronHealth } from "@/health/cron";
import { resetDb } from "../helpers/db";

const ghl = vi.hoisted(() => ({ upsert: vi.fn(), send: vi.fn() }));
vi.mock("@/ghl/client", () => ({ ghlConfigured: () => true, ghlUpsertContact: ghl.upsert, ghlSendMessage: ghl.send, ghlEnsureContactEmail: vi.fn(), GhlError: class extends Error {} }));

const NOW = new Date("2026-12-28T12:00:00Z");
const min = (m: number) => new Date(NOW.getTime() - m * 60_000);
const ok = (job: "meetings" | "webhooks" | "daily", ageMin: number, extra: object = {}) =>
  db.cronRun.create({ data: { job, createdAt: min(10_000), lastStartedAt: min(ageMin), lastFinishedAt: min(ageMin), lastOkAt: min(ageMin), lastStatus: "ok", ...extra } });

beforeEach(async () => {
  await resetDb();
  await db.setting.upsert({ where: { key: "onboarding" }, create: { key: "onboarding", value: { alertEmail: "info@bc.test" } }, update: { value: { alertEmail: "info@bc.test" } } });
  ghl.upsert.mockReset().mockResolvedValue("ct");
  ghl.send.mockReset().mockResolvedValue("m");
});

describe("recordCronRun", () => {
  it("records a clean run, passes the result through, and clears an earlier failure streak", async () => {
    await db.cronRun.create({ data: { job: "daily", failStreak: 2, lastStatus: "error", lastError: "boom" } });
    const r = await recordCronRun("daily", async () => ({ payments: 3 }));
    expect(r).toEqual({ payments: 3 });
    const row = await db.cronRun.findUniqueOrThrow({ where: { job: "daily" } });
    expect(row).toMatchObject({ lastStatus: "ok", lastError: null, failedSteps: null, failStreak: 0 });
    expect(row.lastOkAt).toBeTruthy();
    expect(row.lastFinishedAt).toBeTruthy();
  });

  it("notes steps that report an error, counts the streak, and keeps lastOkAt from moving", async () => {
    await recordCronRun("daily", async () => ({ a: 1 }));
    const before = (await db.cronRun.findUniqueOrThrow({ where: { job: "daily" } })).lastOkAt;
    const bad = async () => ({ payments: { error: "Stripe down" }, ace: 2, receipts: { error: "Drive" } });
    await recordCronRun("daily", bad);
    await recordCronRun("daily", bad);
    const row = await db.cronRun.findUniqueOrThrow({ where: { job: "daily" } });
    expect(row).toMatchObject({ lastStatus: "steps_failed", failedSteps: "payments,receipts", failStreak: 2 });
    expect(row.lastOkAt).toEqual(before);
    expect(failedStepsOf({ x: { error: "e" }, y: 1, z: null })).toEqual(["x: e"]);
  });

  it("records a crash and re-throws it", async () => {
    await expect(recordCronRun("meetings", async () => { throw new Error("db gone"); })).rejects.toThrow("db gone");
    expect(await db.cronRun.findUniqueOrThrow({ where: { job: "meetings" } })).toMatchObject({ lastStatus: "error", lastError: "db gone", failStreak: 1 });
  });

  it("never breaks the job when the record can't be written", async () => {
    const spy = vi.spyOn(db.cronRun, "upsert").mockRejectedValue(new Error("db asleep"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(recordCronRun("daily", async () => "done")).resolves.toBe("done");
    spy.mockRestore();
    quiet.mockRestore();
  });
});

describe("checkCronHealth", () => {
  it("is healthy when every job has finished within its limit", async () => {
    await ok("meetings", 10);
    await ok("webhooks", 6 * 60);
    await ok("daily", 20 * 60);
    const h = await checkCronHealth(NOW);
    expect(h.ok).toBe(true);
    expect(h.jobs.map((j) => j.job).sort()).toEqual(["daily", "meetings", "webhooks"]);
  });

  it("flags a job that has stopped, with how long, and leaves the healthy ones alone", async () => {
    await ok("meetings", CRON_JOBS.meetings.maxMinutes + 90);
    await ok("webhooks", 60);
    await ok("daily", 60);
    const h = await checkCronHealth(NOW);
    expect(h.ok).toBe(false);
    expect(h.problems).toHaveLength(1);
    expect(h.problems[0]).toMatchObject({ job: "meetings", code: "stopped" });
    expect(h.problems[0].text).toMatch(/2 hours/);
  });

  it("doesn't call a job missing while monitoring is new, but does once its limit has passed", async () => {
    await db.cronRun.create({ data: { job: "meetings", createdAt: min(20), lastFinishedAt: min(5), lastOkAt: min(5), lastStatus: "ok" } });
    expect((await checkCronHealth(NOW)).ok).toBe(true); // webhooks and daily have no row yet, but monitoring began 20 minutes ago
    await db.cronRun.update({ where: { job: "meetings" }, data: { createdAt: min(31 * 60) } });
    const h = await checkCronHealth(NOW);
    expect(h.problems.map((p) => `${p.job}:${p.code}`)).toEqual(["webhooks:never_ran", "daily:never_ran"]);
  });

  it("flags a job that keeps failing, but not a single bad run", async () => {
    await ok("meetings", 5);
    await ok("webhooks", 5, { lastStatus: "steps_failed", failedSteps: "invoiceSync", failStreak: 2 });
    await ok("daily", 5, { lastStatus: "error", failStreak: 3 });
    const h = await checkCronHealth(NOW);
    expect(h.problems.map((p) => `${p.job}:${p.code}`)).toEqual(["daily:failing"]);
    expect(h.problems[0].text).toMatch(/crashed on its last 3 runs/);
    expect(h.jobs.find((j) => j.job === "webhooks")).toMatchObject({ ok: true, degraded: ["invoiceSync"] });
  });
});

describe("alertCronHealth", () => {
  const stale = async () => {
    await ok("meetings", 5);
    await ok("webhooks", 5);
    await ok("daily", 40 * 60);
  };

  it("emails the alert address once a day for the same problem, even when the job that notices runs every 15 minutes", async () => {
    await stale();
    const first = await runCronHealth(NOW);
    expect(first).toMatchObject({ ok: false, alerted: 1 });
    expect(ghl.send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(ghl.send.mock.calls[0])).toContain("scheduled job");
    const again = await runCronHealth(new Date(NOW.getTime() + 15 * 60_000));
    expect(again.alerted).toBe(0);
    expect(ghl.send).toHaveBeenCalledTimes(1);
    const nextDay = await runCronHealth(new Date(NOW.getTime() + 25 * 3600_000));
    expect(nextDay.alerted).toBe(1);
  });

  it("sends nothing when all is well, and a new kind of problem is sent at once", async () => {
    await ok("meetings", 5);
    await ok("webhooks", 5);
    await ok("daily", 5);
    expect((await runCronHealth(NOW)).alerted).toBe(0);
    await db.cronRun.update({ where: { job: "daily" }, data: { lastFinishedAt: min(40 * 60) } });
    expect((await runCronHealth(NOW)).alerted).toBe(1);
    await db.cronRun.update({ where: { job: "webhooks" }, data: { lastFinishedAt: min(20 * 60) } });
    expect((await runCronHealth(NOW)).alerted).toBe(1);
  });

  it("doesn't email when the check is healthy, and never throws", async () => {
    expect(await alertCronHealth({ ok: true, problems: [], jobs: [] }, NOW)).toEqual({ alerted: 0 });
    const spy = vi.spyOn(db.cronRun, "findMany").mockRejectedValue(new Error("db asleep"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(runCronHealth(NOW)).resolves.toMatchObject({ ok: true, alerted: 0 });
    spy.mockRestore();
    quiet.mockRestore();
  });
});

describe("GET /api/health", () => {
  it("is 200 when healthy and 503 with the problem when a job has stopped; shows no client or error detail", async () => {
    const { GET } = await import("@/app/api/health/route");
    await db.cronRun.create({ data: { job: "meetings", createdAt: new Date(Date.now() - 86400_000 * 3), lastFinishedAt: new Date(), lastOkAt: new Date(), lastStatus: "ok" } });
    await db.cronRun.create({ data: { job: "webhooks", createdAt: new Date(Date.now() - 86400_000 * 3), lastFinishedAt: new Date(), lastOkAt: new Date(), lastStatus: "ok", lastError: "secret detail" } });
    await db.cronRun.create({ data: { job: "daily", createdAt: new Date(Date.now() - 86400_000 * 3), lastFinishedAt: new Date(), lastOkAt: new Date(), lastStatus: "ok" } });
    const good = await GET();
    expect(good.status).toBe(200);
    expect(await good.json()).toMatchObject({ ok: true, problems: [] });
    await db.cronRun.update({ where: { job: "daily" }, data: { lastFinishedAt: new Date(Date.now() - 3 * 86400_000) } });
    const bad = await GET();
    expect(bad.status).toBe(503);
    const body = JSON.stringify(await bad.json());
    expect(body).toContain("Daily reminders");
    expect(body).not.toContain("secret detail");
    expect(bad.headers.get("cache-control")).toBe("no-store");
  });
});
