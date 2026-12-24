import { db } from "@/lib/db";
import { writeAudit } from "@/audit/log";
import { bulkReady, sendBulk, validBatch, type BulkRow } from "@/notify/bulk";

const ZONE = "America/New_York";
/** A SENDING claim older than this was cut off (the request died); the batch is picked up again. */
const STALE_SENDING_MS = 10 * 60_000;

/** The offset of Eastern time from UTC at the given moment, in ms (negative). */
function zoneOffsetMs(at: Date): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(at).map((x) => [x.type, x.value]),
  );
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** "2026-12-24" and "09:00" read as Eastern time (summer or winter), as a real moment. Null when either is not valid. */
export function easternToDate(date: string, time: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const wall = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  if (Number.isNaN(wall)) return null;
  let guess = wall - zoneOffsetMs(new Date(wall));
  guess = wall - zoneOffsetMs(new Date(guess));
  return new Date(guess);
}

export const formatEastern = (d: Date) => d.toLocaleString("en-US", { timeZone: ZONE, dateStyle: "medium", timeStyle: "short" }) + " Eastern";

export type ScheduleResult = { ok: true; id: string } | { ok: false; error: string };

export async function scheduleBulk(batch: string, rows: BulkRow[], sendAt: Date, actorId: string, now: Date = new Date()): Promise<ScheduleResult> {
  if (!validBatch(batch)) return { ok: false, error: "Give the batch a short name of 3 to 40 letters, numbers or dashes, such as jan-2027-prices." };
  if (sendAt.getTime() < now.getTime() + 60_000) return { ok: false, error: "Pick a time in the future." };
  if (await db.scheduledBulk.findUnique({ where: { batch } })) return { ok: false, error: "A batch with this name is already scheduled or was sent. Use a new name." };
  const row = await db.scheduledBulk.create({ data: { batch, sendAt, rows: rows as unknown as object, total: rows.length, createdById: actorId } });
  await writeAudit({ actorId, action: "bulk_message_scheduled", entity: "Client", entityId: batch, after: { total: rows.length, sendAt: sendAt.toISOString() } });
  return { ok: true, id: row.id };
}

export async function cancelScheduled(id: string, actorId: string): Promise<boolean> {
  const r = await db.scheduledBulk.updateMany({ where: { id, status: "SCHEDULED" }, data: { status: "CANCELLED", finishedAt: new Date() } });
  if (r.count === 1) {
    const row = await db.scheduledBulk.findUniqueOrThrow({ where: { id } });
    await writeAudit({ actorId, action: "bulk_message_schedule_cancelled", entity: "Client", entityId: row.batch, after: { total: row.total } });
  }
  return r.count === 1;
}

const timeLimited = (detail: string) => /time limit/.test(detail);

/**
 * Sends every scheduled batch whose time has come. Called by the 15-minute job (and the "Send now" button).
 * A batch that runs out of time goes back to SCHEDULED and carries on at the next run; messages already sent are
 * skipped by their once-only keys. Returns the number of batches that finished.
 */
export async function runDueBulk(opts: { now?: Date; budgetMs?: number; onlyId?: string; actorId?: string } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  await db.scheduledBulk.updateMany({ where: { status: "SENDING", startedAt: { lt: new Date(now.getTime() - STALE_SENDING_MS) } }, data: { status: "SCHEDULED" } });
  const due = await db.scheduledBulk.findMany({ where: { status: "SCHEDULED", ...(opts.onlyId ? { id: opts.onlyId } : { sendAt: { lte: now } }) }, orderBy: { sendAt: "asc" } });
  let finished = 0;
  for (const b of due) {
    const claimed = await db.scheduledBulk.updateMany({ where: { id: b.id, status: "SCHEDULED" }, data: { status: "SENDING", startedAt: new Date() } });
    if (claimed.count !== 1) continue;
    const ready = await bulkReady();
    if (!ready.ok) {
      // Notices off or GHL not configured: nothing is sent or recorded, and it is tried again at the next run.
      await db.scheduledBulk.update({ where: { id: b.id }, data: { status: "SCHEDULED", result: { waiting: ready.error } } });
      continue;
    }
    const outcomes = await sendBulk(b.batch, b.rows as unknown as BulkRow[], { budgetMs: opts.budgetMs });
    const more = outcomes.some((o) => o.result === "NOT_SENT" && timeLimited(o.detail));
    const count = (r: string) => outcomes.filter((o) => o.result === r).length;
    const result = { total: outcomes.length, sent: count("SENT"), skipped: count("SKIPPED"), failed: count("FAILED"), duplicate: count("DUPLICATE"), notSent: count("NOT_SENT") };
    if (more) {
      await db.scheduledBulk.update({ where: { id: b.id }, data: { status: "SCHEDULED", result } });
      continue;
    }
    await db.scheduledBulk.update({ where: { id: b.id }, data: { status: "DONE", finishedAt: new Date(), result } });
    await writeAudit({ actorId: opts.actorId ?? b.createdById, action: "bulk_message_sent", entity: "Client", entityId: b.batch, after: { ...result, scheduled: true } });
    finished++;
  }
  return finished;
}
