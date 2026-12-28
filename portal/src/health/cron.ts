import { db } from "@/lib/db";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { getOnboardingSettings } from "@/settings/onboarding";

/**
 * The scheduled jobs (vercel.json) and how long each may go without a finished run before it counts as stopped. The
 * limits leave room for a late start or a sleeping database; they are well over each job's own interval.
 */
export const CRON_JOBS = {
  meetings: { label: "Meetings and onboarding calls", every: "15 minutes", maxMinutes: 60 },
  webhooks: { label: "Stripe webhook check and sync", every: "8 hours", maxMinutes: 14 * 60 },
  daily: { label: "Daily reminders and clean-up", every: "day", maxMinutes: 30 * 60 },
} as const;
export type CronJob = keyof typeof CRON_JOBS;
/** A run that crashes or has a failed step this many times in a row is a problem (one bad run is a hiccup). */
export const FAIL_STREAK_ALERT = 3;
export const VERCEL_URL = "https://vercel.com/dashboard";

/** Steps a job reports as `{ error }` instead of throwing. Returns "step: message" for each. */
export const failedStepsOf = (result: unknown): string[] =>
  result && typeof result === "object"
    ? Object.entries(result as Record<string, unknown>).flatMap(([k, v]) => (v && typeof v === "object" && typeof (v as { error?: unknown }).error === "string" ? [`${k}: ${(v as { error: string }).error}`] : []))
    : [];

/**
 * Wraps a cron job so each run is recorded. Recording never changes the job: a database hiccup while writing the
 * record is logged and ignored, and the job's own result (or error) is passed straight through.
 */
export async function recordCronRun<T>(job: CronJob, run: () => Promise<T>, steps: (r: T) => string[] = failedStepsOf): Promise<T> {
  const safe = async (f: () => Promise<unknown>) => {
    try {
      await f();
    } catch (e) {
      console.error(`[cron-health] could not record ${job}:`, (e as Error).message);
    }
  };
  const started = new Date();
  await safe(() => db.cronRun.upsert({ where: { job }, create: { job, lastStartedAt: started, lastStatus: "running" }, update: { lastStartedAt: started, lastStatus: "running" } }));
  let result: T;
  try {
    result = await run();
  } catch (e) {
    await safe(() => db.cronRun.upsert({
      where: { job },
      create: { job, lastStartedAt: started, lastStatus: "error", lastError: (e as Error).message.slice(0, 1000), failStreak: 1 },
      update: { lastStatus: "error", lastError: (e as Error).message.slice(0, 1000), failedSteps: null, failStreak: { increment: 1 } },
    }));
    throw e;
  }
  const failed = steps(result);
  const now = new Date();
  await safe(() => db.cronRun.upsert({
    where: { job },
    create: { job, lastStartedAt: started, lastFinishedAt: now, ...(failed.length ? {} : { lastOkAt: now }), lastStatus: failed.length ? "steps_failed" : "ok", lastError: failed.join(" | ").slice(0, 1000) || null, failedSteps: failed.map((f) => f.split(":")[0]).join(",") || null, failStreak: failed.length ? 1 : 0 },
    update: {
      lastFinishedAt: now,
      ...(failed.length ? {} : { lastOkAt: now }),
      lastStatus: failed.length ? "steps_failed" : "ok",
      lastError: failed.join(" | ").slice(0, 1000) || null,
      failedSteps: failed.map((f) => f.split(":")[0]).join(",") || null,
      failStreak: failed.length ? { increment: 1 } : 0,
    },
  }));
  return result;
}

export type CronProblem = { job: CronJob; code: "never_ran" | "stopped" | "failing"; text: string };
export type CronJobStatus = { job: CronJob; label: string; ok: boolean; minutesSinceFinish: number | null; degraded: string[] };
export type CronHealth = { ok: boolean; problems: CronProblem[]; jobs: CronJobStatus[] };

const ago = (minutes: number) => (minutes >= 48 * 60 ? `${Math.floor(minutes / 1440)} days` : minutes >= 120 ? `${Math.floor(minutes / 60)} hours` : `${minutes} minutes`);

/**
 * Is each scheduled job still running? Read-only. A job is a problem when it has not finished a run within its limit,
 * has never run (once monitoring itself has been going longer than that limit), or has crashed or had a failed step
 * several runs in a row. Texts are plain sentences with no client details, so they are safe to email or publish.
 */
export async function checkCronHealth(now: Date = new Date()): Promise<CronHealth> {
  const rows = new Map((await db.cronRun.findMany()).map((r) => [r.job, r]));
  // Monitoring began when the first row was written: a job with no row only counts as missing after its limit has passed.
  const since = rows.size ? Math.min(...[...rows.values()].map((r) => r.createdAt.getTime())) : now.getTime();
  const problems: CronProblem[] = [];
  const jobs: CronJobStatus[] = [];
  for (const job of Object.keys(CRON_JOBS) as CronJob[]) {
    const spec = CRON_JOBS[job];
    const r = rows.get(job);
    const finishedMin = r?.lastFinishedAt ? Math.floor((now.getTime() - r.lastFinishedAt.getTime()) / 60_000) : null;
    const degraded = r?.failedSteps ? r.failedSteps.split(",").filter(Boolean) : [];
    let bad = false;
    if (!r?.lastFinishedAt) {
      if ((now.getTime() - since) / 60_000 > spec.maxMinutes) {
        bad = true;
        problems.push({ job, code: "never_ran", text: `The "${spec.label}" job (runs every ${spec.every}) has not run since the portal started watching it.` });
      }
    } else if (finishedMin! > spec.maxMinutes) {
      bad = true;
      problems.push({ job, code: "stopped", text: `The "${spec.label}" job (runs every ${spec.every}) has not finished a run for ${ago(finishedMin!)}.` });
    }
    if (r && r.failStreak >= FAIL_STREAK_ALERT) {
      bad = true;
      const what = r.lastStatus === "error" ? "crashed" : `had a failed step (${degraded.join(", ") || "unknown"})`;
      problems.push({ job, code: "failing", text: `The "${spec.label}" job has ${what} on its last ${r.failStreak} runs in a row.` });
    }
    jobs.push({ job, label: spec.label, ok: !bad, minutesSinceFinish: finishedMin, degraded });
  }
  return { ok: problems.length === 0, problems, jobs };
}

/**
 * Emails the alert address (Settings → Onboarding; every Owner and the Super Admin if it is cleared) about a problem:
 * at most once a day for the same set of problems, whichever job's run notices it. Sent whether or not "Client notices"
 * is on. Always logs the problems.
 */
export async function alertCronHealth(health: CronHealth, now: Date = new Date()): Promise<{ alerted: number }> {
  if (health.ok) return { alerted: 0 };
  console.error(`[cron-health] ${health.problems.map((p) => p.text).join(" | ")}`);
  const { alertEmail } = await getOnboardingSettings();
  const people = alertEmail
    ? [{ id: alertEmail, name: "Book Clarity", email: alertEmail }]
    : await db.user.findMany({ where: { role: { in: ["OWNER", "SUPER_ADMIN"] } }, select: { id: true, name: true, email: true } });
  const t = templates.cronAlert({ problems: health.problems.map((p) => p.text), url: VERCEL_URL });
  const signature = health.problems.map((p) => `${p.job}-${p.code}`).sort().join("+");
  let alerted = 0;
  for (const u of people) {
    const r = await sendNotice({ key: `cron-health:${now.toISOString().slice(0, 10)}:${signature}:${u.id}`, kind: "cron_health", to: { name: u.name, email: u.email }, email: { subject: t.subject, html: t.html }, staff: true });
    if (r === "SENT") alerted++;
  }
  return { alerted };
}

/** Check and alert, as each cron run does after its own work. Never throws: a monitor must not break the job it watches. */
export async function runCronHealth(now: Date = new Date()): Promise<CronHealth & { alerted: number }> {
  try {
    const health = await checkCronHealth(now);
    const { alerted } = await alertCronHealth(health, now);
    return { ...health, alerted };
  } catch (e) {
    console.error("[cron-health] check failed:", (e as Error).message);
    return { ok: true, problems: [], jobs: [], alerted: 0 };
  }
}
