import type Stripe from "stripe";
import { db } from "@/lib/db";
import { getStripe } from "@/stripe/client";
import { HANDLED_EVENT_TYPES } from "@/stripe/webhook";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { getOnboardingSettings } from "@/settings/onboarding";

/** An event Stripe still can't deliver after this long has failed more than once: it is not a hiccup. */
export const STALE_HOURS = 6;
/** Stripe keeps events for 30 days. */
const LOOKBACK_DAYS = 30;
/** A claimed event that never finished (a crash or timeout) is stuck after this long. */
const STUCK_MINUTES = 30;
const MAX_EVENTS = 500;
const ENDPOINT_PATH = "/api/stripe/webhook";
export const STRIPE_WEBHOOKS_URL = "https://dashboard.stripe.com/webhooks";

export type ProblemCode = "undelivered" | "unprocessed" | "no_endpoint" | "endpoint_disabled" | "missing_events";
export type WebhookProblem = { code: ProblemCode; text: string };
export type WebhookHealth = {
  ok: boolean;
  problems: WebhookProblem[];
  /** Events Stripe has not been able to deliver for STALE_HOURS or more. */
  undelivered: number;
  oldestUndeliveredHours: number | null;
  /** Events the portal received but never finished handling. */
  unprocessed: number;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Is Stripe's payment news reaching the portal? Checks, without changing anything:
 * - the webhook endpoint exists, is enabled (Stripe switches off an endpoint that keeps failing) and is subscribed to
 *   every event type the portal acts on;
 * - no event has sat undelivered for STALE_HOURS or more (the daily retry has not fixed it);
 * - no received event is stuck half-processed in the portal.
 * The problems are plain sentences with no client names or amounts, so they are safe to email.
 */
export async function checkWebhookHealth(opts: { stripe?: Stripe; now?: Date } = {}): Promise<WebhookHealth> {
  const api = opts.stripe ?? getStripe();
  const now = (opts.now ?? new Date()).getTime();
  const problems: WebhookProblem[] = [];

  const endpoints = await api.webhookEndpoints.list({ limit: 100 });
  const mine = endpoints.data.filter((e) => e.url.endsWith(ENDPOINT_PATH));
  const live = mine.find((e) => e.status === "enabled");
  if (mine.length === 0) {
    problems.push({ code: "no_endpoint", text: "Stripe has no webhook endpoint pointing at the portal, so no payment news is being sent." });
  } else if (!live) {
    problems.push({ code: "endpoint_disabled", text: "The portal's webhook endpoint is switched off in Stripe (Stripe does this when an endpoint keeps failing), so no payment news is being sent." });
  } else if (!live.enabled_events.includes("*")) {
    const missing = HANDLED_EVENT_TYPES.filter((t) => !live.enabled_events.includes(t));
    if (missing.length) problems.push({ code: "missing_events", text: `The webhook endpoint is not subscribed to ${plural(missing.length, "event type")} the portal needs: ${missing.join(", ")}.` });
  }

  const since = Math.floor((now - LOOKBACK_DAYS * 86400_000) / 1000);
  const staleBefore = Math.floor((now - STALE_HOURS * 3600_000) / 1000);
  let undelivered = 0;
  let oldest = Infinity;
  const byType = new Map<string, number>();
  let seen = 0;
  for await (const ev of api.events.list({ delivery_success: false, created: { gte: since }, limit: 100 })) {
    if (++seen > MAX_EVENTS) break;
    if (ev.pending_webhooks > 0 && ev.created <= staleBefore) {
      undelivered++;
      oldest = Math.min(oldest, ev.created);
      byType.set(ev.type, (byType.get(ev.type) ?? 0) + 1);
    }
  }
  const oldestUndeliveredHours = undelivered ? Math.floor((now / 1000 - oldest) / 3600) : null;
  if (undelivered) {
    const kinds = [...byType.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t, n]) => `${t} ×${n}`).join(", ");
    const age = oldestUndeliveredHours! >= 48 ? `${Math.floor(oldestUndeliveredHours! / 24)} days` : `${oldestUndeliveredHours} hours`;
    problems.push({ code: "undelivered", text: `${plural(undelivered, "event")} Stripe could not deliver to the portal (the oldest for ${age}): ${kinds}.` });
  }

  const unprocessed = await db.stripeEvent.count({ where: { processedAt: null, receivedAt: { lt: new Date(now - STUCK_MINUTES * 60_000) } } });
  if (unprocessed) problems.push({ code: "unprocessed", text: `${plural(unprocessed, "event")} reached the portal but never finished processing.` });

  return { ok: problems.length === 0, problems, undelivered, oldestUndeliveredHours, unprocessed };
}

/**
 * Emails the Owners and the Super Admin when the check finds a problem: at most one email per person per day for the
 * same set of problems (so a problem that lasts is repeated daily, and a new kind of problem is sent at once).
 * Sent whether or not "Client notices" is on. Always logs the problems, even when no email can go out.
 */
export async function alertWebhookHealth(health: WebhookHealth, now: Date = new Date()): Promise<{ alerted: number }> {
  if (health.ok) return { alerted: 0 };
  console.error(`[webhook-health] ${health.problems.map((p) => p.text).join(" | ")}`);
  // One company inbox (Settings → Onboarding); if it is cleared, every Owner and the Super Admin.
  const { alertEmail } = await getOnboardingSettings();
  const people = alertEmail
    ? [{ id: alertEmail, name: "Book Clarity", email: alertEmail }]
    : await db.user.findMany({ where: { role: { in: ["OWNER", "SUPER_ADMIN"] } }, select: { id: true, name: true, email: true } });
  const t = templates.webhookAlert({ problems: health.problems.map((p) => p.text), url: STRIPE_WEBHOOKS_URL });
  const signature = health.problems.map((p) => p.code).sort().join("+");
  let alerted = 0;
  for (const u of people) {
    const r = await sendNotice({ key: `webhook-health:${now.toISOString().slice(0, 10)}:${signature}:${u.id}`, kind: "webhook_health", to: { name: u.name, email: u.email }, email: { subject: t.subject, html: t.html }, staff: true });
    if (r === "SENT") alerted++;
  }
  return { alerted };
}

/** The check and the alert together, as the cron runs them. */
export async function runWebhookHealth(opts: { stripe?: Stripe; now?: Date } = {}): Promise<WebhookHealth & { alerted: number }> {
  const health = await checkWebhookHealth(opts);
  const { alerted } = await alertWebhookHealth(health, opts.now);
  return { ...health, alerted };
}
