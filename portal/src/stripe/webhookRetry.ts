import type Stripe from "stripe";
import { getStripe } from "@/stripe/client";

const LOOKBACK_DAYS = 7;
/** Events younger than this may still be in their first delivery attempt, so they are left alone. */
const SETTLE_MINUTES = 30;
const MAX_PER_RUN = 50;

export type WebhookRetryResult = { found: number; resent: number; failed: number; endpoint: string | null };

/**
 * Stripe keeps trying to deliver an event for a while, then gives up and leaves it "undelivered". This finds those
 * events for the last week and asks Stripe to send them again to the portal's webhook endpoint. The portal's handlers
 * are safe to run twice (a late event never overwrites newer information), so resending is harmless.
 */
export async function retryUndeliveredEvents(stripe?: Stripe, now = Date.now()): Promise<WebhookRetryResult> {
  const api = stripe ?? getStripe();
  const endpoints = await api.webhookEndpoints.list({ limit: 100 });
  const mine = endpoints.data.find((e) => e.status === "enabled" && e.url.endsWith("/api/stripe/webhook"));
  if (!mine) return { found: 0, resent: 0, failed: 0, endpoint: null };

  const since = Math.floor((now - LOOKBACK_DAYS * 86400_000) / 1000);
  const settled = Math.floor((now - SETTLE_MINUTES * 60_000) / 1000);
  const todo: string[] = [];
  for await (const ev of api.events.list({ delivery_success: false, created: { gte: since }, limit: 100 })) {
    if (ev.pending_webhooks > 0 && ev.created <= settled) todo.push(ev.id);
    if (todo.length >= MAX_PER_RUN) break;
  }

  let resent = 0;
  let failed = 0;
  for (const id of todo) {
    try {
      await api.rawRequest("POST", `/v1/events/${id}/retry`, { webhook_endpoint: mine.id });
      resent++;
    } catch (e) {
      failed++;
      console.error(`[webhook-retry] ${id}:`, (e as Error).message);
    }
  }
  return { found: todo.length, resent, failed, endpoint: mine.id };
}
