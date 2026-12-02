import { afterEach, describe, expect, it } from "vitest";
import { ghlConfigured, ghlToken, redactGhl } from "@/ghl/client";

const ENV = { ...process.env };
afterEach(() => {
  process.env = { ...ENV };
});

describe("ghlToken", () => {
  it("ignores stray spaces and line breaks, and a token pasted more than once", () => {
    process.env.GHL_API_TOKEN = "  pit-abc-123\npit-abc-123 pit-abc-123\n";
    expect(ghlToken()).toBe("pit-abc-123");
    process.env.GHL_LOCATION_ID = " loc1 ";
    expect(ghlConfigured()).toBe(true);
  });
  it("is not configured without both settings", () => {
    process.env.GHL_API_TOKEN = "";
    process.env.GHL_LOCATION_ID = "loc1";
    expect(ghlConfigured()).toBe(false);
    process.env.GHL_API_TOKEN = "pit-abc-123";
    delete process.env.GHL_LOCATION_ID;
    expect(ghlConfigured()).toBe(false);
  });
});

describe("redactGhl", () => {
  it("hides a token or Authorization header in an error message", () => {
    const msg = 'Headers.append: "Bearer pit-us-1234-5678 pit-us-1234-5678" is an invalid header value. also pit-us-9999-aaaa';
    const out = redactGhl(msg);
    expect(out).not.toContain("pit-us");
    expect(out).toContain("is an invalid header value");
  });
});
