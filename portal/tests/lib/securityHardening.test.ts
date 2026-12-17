import { afterEach, describe, expect, it } from "vitest";
import { hasBearer, secretsMatch } from "@/lib/secrets";
import { signLink, verifyLink } from "@/lib/links";
import nextConfig, { securityHeaders } from "../../next.config";

const req = (auth?: string) => new Request("https://x.test/api", { headers: auth ? { authorization: auth } : {} });

describe("secret comparison", () => {
  it("matches only identical secrets", () => {
    expect(secretsMatch("abc123", "abc123")).toBe(true);
    expect(secretsMatch("abc124", "abc123")).toBe(false);
    expect(secretsMatch("abc", "abc123")).toBe(false);
  });

  it("hasBearer needs the Bearer secret, and refuses when no secret is set", () => {
    expect(hasBearer(req("Bearer s3cret"), "s3cret")).toBe(true);
    expect(hasBearer(req("bearer s3cret"), "s3cret")).toBe(true);
    expect(hasBearer(req("Bearer nope"), "s3cret")).toBe(false);
    expect(hasBearer(req(), "s3cret")).toBe(false);
    expect(hasBearer(req("Bearer "), "")).toBe(false);
    expect(hasBearer(req("Bearer s3cret"), undefined)).toBe(false);
  });
});

describe("signed public links", () => {
  const original = process.env.AUTH_SECRET;
  afterEach(() => { process.env.AUTH_SECRET = original; });

  it("round-trips with a real AUTH_SECRET and rejects a tampered token", () => {
    const t = signLink("pay", "inv_1");
    expect(verifyLink("pay", t)).toBe("inv_1");
    expect(verifyLink("receipt", t)).toBeNull();
    expect(verifyLink("pay", t.slice(0, -2) + "xx")).toBeNull();
  });

  it("never signs or accepts links when AUTH_SECRET is missing or short", () => {
    const t = signLink("pay", "inv_1");
    process.env.AUTH_SECRET = "";
    expect(() => signLink("pay", "inv_1")).toThrow(/AUTH_SECRET/);
    expect(verifyLink("pay", t)).toBeNull();
    // A link forged with an empty key is refused.
    const { createHmac } = require("node:crypto") as typeof import("node:crypto");
    const forged = `inv_1.${createHmac("sha256", "").update("pay:inv_1").digest("base64url")}`;
    expect(verifyLink("pay", forged)).toBeNull();
    process.env.AUTH_SECRET = "too-short";
    expect(verifyLink("pay", t)).toBeNull();
  });
});

describe("browser security headers", () => {
  it("are sent on every path and stop other sites framing the portal", async () => {
    const rules = await nextConfig.headers!();
    expect(rules).toEqual([{ source: "/:path*", headers: securityHeaders }]);
    const h = Object.fromEntries(securityHeaders.map((x) => [x.key, x.value]));
    expect(h["X-Frame-Options"]).toBe("SAMEORIGIN");
    expect(h["Content-Security-Policy"]).toContain("frame-ancestors 'self'");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Strict-Transport-Security"]).toMatch(/max-age=\d+/);
  });
});
