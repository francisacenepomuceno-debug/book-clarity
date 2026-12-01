import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { retryUndeliveredEvents } from "@/stripe/webhookRetry";

const NOW = new Date("2026-12-01T12:00:00Z").getTime();
const sec = (ms: number) => Math.floor(ms / 1000);
const ev = (id: string, ageMin: number, pending = 1) => ({ id, created: sec(NOW - ageMin * 60_000), pending_webhooks: pending });

function fake(events: ReturnType<typeof ev>[], endpoints = [{ id: "we_1", status: "enabled", url: "https://x.vercel.app/api/stripe/webhook" }]) {
  const rawRequest = vi.fn(async (_m: string, path: string) => { if (path.includes("evt_bad")) throw new Error("nope"); return {}; });
  const api = {
    webhookEndpoints: { list: vi.fn(async () => ({ data: endpoints })) },
    events: { list: vi.fn(() => (async function* () { for (const e of events) yield e; })()) },
    rawRequest,
  };
  return { api: api as unknown as Stripe, rawRequest, list: api.events.list };
}

describe("retryUndeliveredEvents", () => {
  it("resends settled undelivered events to the portal endpoint, skips brand-new ones, and counts failures", async () => {
    const { api, rawRequest, list } = fake([ev("evt_old", 600), ev("evt_new", 5), ev("evt_done", 600, 0), ev("evt_bad", 900)]);
    const r = await retryUndeliveredEvents(api, NOW);
    expect(r).toEqual({ found: 2, resent: 1, failed: 1, endpoint: "we_1" });
    expect(rawRequest).toHaveBeenCalledWith("POST", "/v1/events/evt_old/retry", { webhook_endpoint: "we_1" });
    expect(rawRequest).not.toHaveBeenCalledWith("POST", "/v1/events/evt_new/retry", expect.anything());
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ delivery_success: false }));
  });

  it("does nothing when there is no enabled portal endpoint", async () => {
    const { api, rawRequest } = fake([ev("evt_old", 600)], [{ id: "we_2", status: "disabled", url: "https://x/api/stripe/webhook" }]);
    expect(await retryUndeliveredEvents(api, NOW)).toEqual({ found: 0, resent: 0, failed: 0, endpoint: null });
    expect(rawRequest).not.toHaveBeenCalled();
  });
});
