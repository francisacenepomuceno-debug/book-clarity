import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { noticesOn } from "@/settings/launch";
import { redactGhl, ghlCalendarEvents, ghlConfigured, ghlCreateAppointment, ghlFreeSlots, ghlSendMessage, type GhlCalendarEvent } from "@/ghl/client";
import { withLogo } from "@/notify/brand";

const DAY = 86400_000;
const CANCELLED = new Set(["cancelled", "canceled", "invalid"]);

export type SeriesPlan = {
  calendarId: string;
  /** Used in the client's email: "monthly" or "quarterly". */
  label: string;
  everyMonths: number;
  /** Meetings in the whole series, the client's own first booking included. */
  total: number;
  /** The GHL user the appointments are assigned to (the calendar's primary member). */
  assignedUserId: string;
  /** Length of each meeting, for the calendar file. Default 60. */
  durationMinutes?: number;
};
export type MeetingSeriesSettings = { timezone: string; plans: SeriesPlan[] };

/** Jose and Alex's two collective calendars; Alex is the primary member, so meetings use his Zoom. Override with a "meetingSeries" row in Setting. */
export const DEFAULT_MEETING_SERIES: MeetingSeriesSettings = {
  timezone: "America/New_York",
  plans: [
    { calendarId: "Fy4Z1nfdADxyF2g7Brng", label: "monthly", everyMonths: 1, total: 12, assignedUserId: "APQgPxB1Lby7enKRnP33", durationMinutes: 60 },
    { calendarId: "bLCQqNi5fMd2olLcQcRU", label: "quarterly", everyMonths: 3, total: 4, assignedUserId: "APQgPxB1Lby7enKRnP33", durationMinutes: 60 },
  ],
};

export async function getMeetingSeriesSettings(): Promise<MeetingSeriesSettings> {
  const row = await db.setting.findUnique({ where: { key: "meetingSeries" } });
  return { ...DEFAULT_MEETING_SERIES, ...((row?.value as Partial<MeetingSeriesSettings> | null) ?? {}) };
}

// ---- time-zone helpers (no dependencies) ----
function localParts(utcMs: number, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" })
      .formatToParts(new Date(utcMs))
      .map((x) => [x.type, Number(x.value)]),
  );
  return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute };
}
function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  const offset = (t: number) => {
    const l = localParts(t, tz);
    return Date.UTC(l.y, l.mo - 1, l.d, l.h, l.mi) - Math.floor(t / 60_000) * 60_000;
  };
  return asUtc - offset(asUtc - offset(asUtc));
}

/**
 * The recurring slot for a later meeting: the same weekday-of-the-month (e.g. the 2nd Tuesday, or the last one when
 * there is no 5th) and the same local time as the first meeting, `monthsAhead` months later. `periodEnd` is the end
 * of that calendar month: a busy slot is replaced by the next free one, but never later than this.
 */
export function recurringSlot(firstStart: Date, monthsAhead: number, tz: string): { target: Date; periodEnd: Date } {
  const f = localParts(firstStart.getTime(), tz);
  const weekday = new Date(Date.UTC(f.y, f.mo - 1, f.d)).getUTCDay();
  const nth = Math.ceil(f.d / 7);
  const first = new Date(Date.UTC(f.y, f.mo - 1 + monthsAhead, 1));
  const y = first.getUTCFullYear();
  const mo = first.getUTCMonth() + 1;
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const matches: number[] = [];
  for (let d = 1; d <= days; d++) if (new Date(Date.UTC(y, mo - 1, d)).getUTCDay() === weekday) matches.push(d);
  const day = matches[Math.min(nth, matches.length) - 1];
  return {
    target: new Date(zonedToUtc(y, mo, day, f.h, f.mi, tz)),
    periodEnd: new Date(zonedToUtc(y, mo + 1, 1, 0, 0, tz) - 1),
  };
}

/** The earliest free slot at or after `from` and not after `until`, from GHL's slot start strings. */
export function firstSlotWithin(slots: string[], from: Date, until: Date): string | null {
  for (const s of slots) {
    const t = new Date(s).getTime();
    if (!Number.isNaN(t) && t >= from.getTime() && t <= until.getTime()) return s;
  }
  return null;
}

/**
 * One tap puts every meeting in the client's calendar: the links open their calendar app and subscribe to the meetings
 * (no file to download). Each calendar app has its own link format, so there is one link per app.
 */
export function calendarLinksHtml(httpsUrl: string, count: number): string {
  const webcal = httpsUrl.replace(/^https?:\/\//, "webcal://");
  const google = `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`;
  const outlook = `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(httpsUrl)}&name=${encodeURIComponent("Book Clarity meetings")}`;
  return (
    `<p><strong>Add all ${count} meetings to your calendar with one click:</strong></p>` +
    `<ul><li><a href="${google}">Google Calendar</a></li>` +
    `<li><a href="${webcal}">Apple Calendar, or Outlook on your computer or phone</a></li>` +
    `<li><a href="${outlook}">Outlook.com</a></li></ul>` +
    `<p>They appear in a calendar called &ldquo;Book Clarity meetings&rdquo;.</p>`
  );
}

/** The one email a client gets about a series: every date and time, a Zoom link for each, and one calendar file. */
export function datesEmailHtml(o: { label: string; timezone: string; meetings: { start: Date; zoom: string | null }[]; missed: number; calendarUrl: string | null }): string {
  const items = o.meetings
    .map((m) => `<li><strong>${fmt(m.start, o.timezone)}</strong>${m.zoom ? ` &ndash; <a href="${m.zoom}">Join on Zoom</a>` : ""}</li>`)
    .join("");
  const cal = o.calendarUrl ? calendarLinksHtml(o.calendarUrl, o.meetings.length) : "";
  const miss = o.missed ? `<p>We couldn't find a time for ${o.missed} more; we'll be in touch to schedule ${o.missed === 1 ? "it" : "those"}.</p>` : "";
  return `<p>Your ${o.label} strategy sessions with Jose and Alex are booked. Here is every date and time:</p><ul>${items}</ul>${cal}${miss}<p>This is the only email you'll get about these meetings. If you need to change a date, just reply to this email.</p>`;
}

type Deps = {
  events?: (calendarId: string, from: Date, to: Date) => Promise<GhlCalendarEvent[]>;
  slots?: typeof ghlFreeSlots;
  create?: typeof ghlCreateAppointment;
  send?: typeof ghlSendMessage;
};
export type SeriesResult = { newSeries: number; booked: number; missed: number; stillPending: number; failed: number; skipped?: string };

const fmt = (d: Date, tz: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(d);

/**
 * Clients book their first meeting on one of the collective calendars. This finds new first bookings, plans the rest
 * of the series (12 monthly or 4 quarterly, the first one included) on the same weekday of the month and time, and
 * books each one. If Jose and Alex aren't both free at that time it takes the next free slot, never later than the end
 * of that month. A meeting with no free slot is retried on every run until its month is over, then marked missed.
 * The client gets one email listing every date.
 */
export async function syncMeetingSeries(opts: { now?: Date } = {}, deps: Deps = {}): Promise<SeriesResult> {
  const now = opts.now ?? new Date();
  const result: SeriesResult = { newSeries: 0, booked: 0, missed: 0, stillPending: 0, failed: 0 };
  if (!ghlConfigured() && !(deps.events && deps.slots && deps.create)) {
    const missing = ["GHL_API_TOKEN", "GHL_LOCATION_ID"].filter((k) => !process.env[k]);
    return { ...result, skipped: `GHL not connected: ${missing.join(" and ")} not set in this environment` };
  }
  const settings = await getMeetingSeriesSettings();
  const fetchEvents = deps.events ?? ((id: string, from: Date, to: Date) => ghlCalendarEvents(id, from, to));
  const freeSlots = deps.slots ?? ghlFreeSlots;
  const create = deps.create ?? ghlCreateAppointment;
  const send = deps.send ?? ghlSendMessage;

  // 1. New first bookings → new series.
  const known = new Set<string>();
  for (const s of await db.meetingSeries.findMany({ select: { firstEventId: true } })) known.add(s.firstEventId);
  for (const i of await db.meetingSeriesItem.findMany({ where: { eventId: { not: null } }, select: { eventId: true } })) if (i.eventId) known.add(i.eventId);

  for (const plan of settings.plans) {
    let events: GhlCalendarEvent[] = [];
    try {
      for (let from = now.getTime() - 30 * DAY; from < now.getTime() + 420 * DAY; from += 180 * DAY) events = events.concat(await fetchEvents(plan.calendarId, new Date(from), new Date(from + 180 * DAY)));
    } catch (e) {
      result.failed++;
      console.error(`[meeting-series] reading ${plan.label} calendar:`, redactGhl((e as Error).message));
      continue;
    }
    const fresh = events
      .filter((e) => e.contactId && !e.deleted && !CANCELLED.has((e.appointmentStatus ?? "").toLowerCase()) && !known.has(e.id) && !Number.isNaN(new Date(e.startTime).getTime()))
      .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
    for (const e of fresh) {
      const contactId = e.contactId as string;
      // One series per client and calendar at a time: a later booking by the same client is a reschedule or an extra meeting.
      const existing = await db.meetingSeries.findFirst({ where: { calendarId: plan.calendarId, contactId, createdAt: { gt: new Date(now.getTime() - plan.total * plan.everyMonths * 31 * DAY) } } });
      if (existing) continue;
      const start = new Date(e.startTime);
      const items = Array.from({ length: plan.total - 1 }, (_, k) => {
        const { target, periodEnd } = recurringSlot(start, (k + 1) * plan.everyMonths, settings.timezone);
        return { sequence: k + 1, targetStart: target, periodEnd };
      });
      try {
        await db.meetingSeries.create({ data: { calendarId: plan.calendarId, contactId, firstEventId: e.id, firstStartsAt: start, firstAddress: e.address ?? null, everyMonths: plan.everyMonths, total: plan.total, items: { create: items } } });
        result.newSeries++;
      } catch (err) {
        // Another run created it a moment ago (firstEventId is unique).
        if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
      }
      known.add(e.id);
    }
  }

  // 2. Book what's pending.
  const open = await db.meetingSeries.findMany({ where: { items: { some: { status: "pending" } } }, include: { items: { orderBy: { sequence: "asc" } } } });
  for (const series of open) {
    const plan = settings.plans.find((p) => p.calendarId === series.calendarId);
    if (!plan) continue;
    for (const item of series.items) {
      if (item.status !== "pending") continue;
      if (item.periodEnd.getTime() < now.getTime()) {
        await db.meetingSeriesItem.update({ where: { id: item.id }, data: { status: "missed", note: item.note ?? "No free slot before the end of that month." } });
        result.missed++;
        continue;
      }
      // Claim it so an overlapping run skips it (a claim older than 5 minutes is assumed dead).
      const claimed = await db.meetingSeriesItem.updateMany({
        where: { id: item.id, status: "pending", OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(now.getTime() - 5 * 60_000) } }] },
        data: { claimedAt: now },
      });
      if (claimed.count === 0) {
        result.stillPending++;
        continue;
      }
      try {
        const from = new Date(Math.max(item.targetStart.getTime(), now.getTime() + 3600_000));
        const slots = await freeSlots(series.calendarId, from, item.periodEnd, settings.timezone);
        const slot = firstSlotWithin(slots, from, item.periodEnd);
        if (!slot) {
          await db.meetingSeriesItem.update({ where: { id: item.id }, data: { attempts: { increment: 1 }, note: "No free slot yet for that month.", claimedAt: null } });
          result.stillPending++;
          continue;
        }
        const made = await create({ calendarId: series.calendarId, contactId: series.contactId, startTime: slot, assignedUserId: plan.assignedUserId, title: `Book Clarity ${plan.label} meeting` });
        await db.meetingSeriesItem.update({ where: { id: item.id }, data: { status: "booked", eventId: made.id, address: made.address, bookedStart: new Date(slot), attempts: { increment: 1 }, note: null, claimedAt: null } });
        result.booked++;
      } catch (e) {
        result.failed++;
        result.stillPending++;
        await db.meetingSeriesItem.update({ where: { id: item.id }, data: { attempts: { increment: 1 }, note: (e as Error).message.slice(0, 200) } });
        console.error(`[meeting-series] ${series.id} #${item.sequence}:`, redactGhl((e as Error).message));
      }
    }
  }

  // 3. One email per series once nothing is pending.
  const done = await db.meetingSeries.findMany({ where: { summarySentAt: null, items: { none: { status: "pending" } } }, include: { items: { orderBy: { sequence: "asc" } } } });
  for (const series of done) {
    const plan = settings.plans.find((p) => p.calendarId === series.calendarId);
    const booked = series.items.filter((i) => i.status === "booked" && i.bookedStart);
    const missed = series.items.filter((i) => i.status === "missed");
    if (!plan || (!booked.length && !missed.length)) continue;
    const html = datesEmailHtml({
      label: plan.label,
      timezone: settings.timezone,
      meetings: [{ start: series.firstStartsAt, zoom: series.firstAddress }, ...booked.map((i) => ({ start: i.bookedStart as Date, zoom: i.address }))],
      missed: missed.length,
      calendarUrl: process.env.PORTAL_BASE_URL ? `${process.env.PORTAL_BASE_URL.trim().replace(/\/$/, "")}/api/meetings/calendar/${series.icsToken}.ics` : null,
    });
    const mine = await db.meetingSeries.updateMany({ where: { id: series.id, summarySentAt: null }, data: { summarySentAt: now } });
    if (mine.count === 0) continue; // another run is sending it
    // Same rule as every other client notice: while the Launch switch is off nothing is sent, and it isn't sent later.
    if (!(await noticesOn())) {
      console.warn(`[meeting-series] dates email for series ${series.id} not sent: client notices are off`);
      continue;
    }
    try {
      await send({
        contactId: series.contactId,
        type: "Email",
        subject: `Your ${plan.label} meetings with Book Clarity`,
        html: withLogo(html),
      });
    } catch (e) {
      await db.meetingSeries.update({ where: { id: series.id }, data: { summarySentAt: null } });
      console.error(`[meeting-series] summary email ${series.id}:`, redactGhl((e as Error).message));
    }
  }
  return result;
}
