import { describe, expect, it } from "vitest";
import type Stripe from "stripe";
import { servicePeriodOf } from "@/stripe/lines";

const T = (d: string) => Math.floor(new Date(d).getTime() / 1000);
const line = (description: string, start: string, end: string, metadata: Record<string, string> = {}) => ({ description, metadata, period: { start: T(start), end: T(end) } });
const inv = (lines: unknown[], sub: string | null = "sub_1") =>
  ({ lines: { data: lines }, parent: sub ? { subscription_details: { subscription: sub } } : null, period_start: T("2026-10-07T16:00Z"), period_end: T("2026-11-07T16:00Z") }) as unknown as Stripe.Invoice;

describe("service period of an invoice", () => {
  it("is the month the package line covers, not Stripe's lagging invoice period", () => {
    const p = servicePeriodOf(inv([line("1 × Monthly Essentials", "2026-11-07T16:00Z", "2026-12-07T16:00Z")]))!;
    expect(p.start.toISOString()).toBe("2026-11-07T16:00:00.000Z");
    expect(p.end.toISOString()).toBe("2026-12-07T16:00:00.000Z");
  });

  it("covers the same month on a first bill with a card-fee line", () => {
    const p = servicePeriodOf(inv([line("1 × Monthly Essentials", "2026-05-07T16:00Z", "2026-06-07T16:00Z"), line("1 × 3% Credit Card Fee", "2026-05-07T16:00Z", "2026-06-07T16:00Z")]))!;
    expect(p.start.toISOString()).toBe("2026-05-07T16:00:00.000Z");
    expect(p.end.toISOString()).toBe("2026-06-07T16:00:00.000Z");
  });

  it("has none for an onboarding fee or an invoice outside a subscription", () => {
    expect(servicePeriodOf(inv([line("Essentials - Onboarding Fee", "2026-04-17T15:20Z", "2026-04-17T15:20Z", { kind: "ONBOARDING" })], null))).toBeNull();
    expect(servicePeriodOf(inv([line("Onboarding fee", "2026-04-17T15:20Z", "2026-05-17T15:20Z")]))).toBeNull();
    expect(servicePeriodOf(inv([line("Monthly Growth Package", "2026-04-30T17:18Z", "2026-04-30T17:18Z")], null))).toBeNull();
  });

  it("ignores an onboarding line sitting next to the package line", () => {
    const p = servicePeriodOf(inv([line("Onboarding fee", "2026-05-07T16:00Z", "2026-05-07T16:00Z"), line("1 × Monthly Essentials", "2026-05-07T16:00Z", "2026-06-07T16:00Z")]))!;
    expect(p.end.toISOString()).toBe("2026-06-07T16:00:00.000Z");
  });

  it("ignores the free-trial line and reads a hand-billed-ahead package's dates from its text", () => {
    const p = servicePeriodOf(inv([
      line("Credit card / Link processing fee (3%)", "2026-12-23T01:45Z", "2026-12-23T01:45Z"),
      line("Essential Package: January 6 to February 6, 2027", "2026-12-23T01:45Z", "2026-12-23T01:45Z"),
      line("Trial period for Essential Package", "2026-12-23T01:45Z", "2027-02-06T19:52Z"),
    ]))!;
    expect(p.start.toISOString()).toBe("2027-01-06T12:00:00.000Z");
    expect(p.end.toISOString()).toBe("2027-02-06T12:00:00.000Z");
  });

  it("a trial line alone gives no period, and a December-to-January text rolls the start year back", () => {
    expect(servicePeriodOf(inv([line("Trial period for Essential Package", "2026-12-23T01:45Z", "2027-02-06T19:52Z")]))).toBeNull();
    const p = servicePeriodOf(inv([line("Essential Package: December 6 to January 6, 2027", "2026-12-01T00:00Z", "2026-12-01T00:00Z")]))!;
    expect(p.start.toISOString()).toBe("2026-12-06T12:00:00.000Z");
  });
});
