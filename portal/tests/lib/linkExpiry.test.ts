import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXPIRY_DAYS, EXPIRED_LINK_MESSAGE, LEGACY_LINKS_VALID_UNTIL, linkExpired, signLink, verifyLink } from "@/lib/links";
import { startPaymentUpdate } from "@/notify/paymentLink";
import { loadOnboarding } from "@/onboarding/steps";

const KEY = "0123456789abcdef0123456789abcdef";
const DAY = 86_400_000;
/** A link as it was made before expiry existed: id.signature. */
const legacy = (purpose: string, id: string) => `${id}.${createHmac("sha256", KEY).update(`${purpose}:${id}`).digest("base64url")}`;

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", KEY);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-28T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("expiring links", () => {
  it("work until their lifetime is up, then say expired (not just invalid)", () => {
    const t = signLink("update-payment", "c_1");
    expect(t.split(".")).toHaveLength(3);
    expect(verifyLink("update-payment", t)).toBe("c_1");
    vi.setSystemTime(Date.now() + 59 * DAY);
    expect(verifyLink("update-payment", t)).toBe("c_1");
    vi.setSystemTime(Date.now() + 2 * DAY);
    expect(verifyLink("update-payment", t)).toBeNull();
    expect(linkExpired("update-payment", t)).toBe(true);
    expect(linkExpired("update-payment", "c_1.garbage.sig")).toBe(false);
  });

  it("can't have the date edited, or be used for another purpose", () => {
    const t = signLink("sub-payment", "sub_1");
    const [id, exp, sig] = t.split(".");
    const later = (parseInt(exp, 36) + 365 * 86400).toString(36);
    expect(verifyLink("sub-payment", `${id}.${later}.${sig}`)).toBeNull();
    expect(verifyLink("update-payment", t)).toBeNull();
    expect(verifyLink("sub-payment", `other.${exp}.${sig}`)).toBeNull();
    vi.setSystemTime(Date.now() + 90 * DAY);
    expect(linkExpired("sub-payment", `${id}.${later}.${sig}`)).toBe(false); // forged: neither valid nor "expired"
  });

  it("each expiring purpose has a lifetime", () => {
    for (const p of ["update-payment", "sub-payment", "retry-payment", "ace-card-pay", "ace-continue", "onboarding"]) expect(EXPIRY_DAYS[p]).toBeGreaterThan(0);
  });

  it("the public pages show the expired message", async () => {
    const t = signLink("update-payment", "c_1");
    const o = signLink("onboarding", "ob_1");
    vi.setSystemTime(Date.now() + 61 * DAY);
    expect(await startPaymentUpdate(t, "https://x.test")).toEqual({ error: EXPIRED_LINK_MESSAGE });
    expect(await loadOnboarding(o)).toEqual({ error: EXPIRED_LINK_MESSAGE });
  });
});

describe("links sent before expiry existed", () => {
  it("keep working until the cut-off, then stop", () => {
    const t = legacy("update-payment", "c_1");
    expect(verifyLink("update-payment", t)).toBe("c_1");
    vi.setSystemTime(LEGACY_LINKS_VALID_UNTIL - DAY);
    expect(verifyLink("update-payment", t)).toBe("c_1");
    vi.setSystemTime(LEGACY_LINKS_VALID_UNTIL + DAY);
    expect(verifyLink("update-payment", t)).toBeNull();
    expect(linkExpired("update-payment", t)).toBe(true);
  });
  it("a forged one never works", () => {
    expect(verifyLink("update-payment", "c_1.AAAA")).toBeNull();
    expect(linkExpired("update-payment", "c_1.AAAA")).toBe(false);
  });
});

describe("links people keep (receipts, unsubscribe, referral, contract copies)", () => {
  it("never expire and keep the same address", () => {
    for (const p of ["receipt", "lead-unsubscribe", "referral", "contract-copy", "continuation-copy"]) {
      const t = signLink(p, "id_1");
      expect(t.split(".")).toHaveLength(2);
      expect(signLink(p, "id_1")).toBe(t);
      vi.setSystemTime(new Date("2035-01-01T00:00:00Z"));
      expect(verifyLink(p, t)).toBe("id_1");
      vi.setSystemTime(new Date("2026-12-28T12:00:00Z"));
    }
  });
  it("don't accept a dated form (so a dated link can't be built for them)", () => {
    expect(verifyLink("receipt", "id_1.zzzzzz.sig")).toBeNull();
  });
});
