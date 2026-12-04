import { describe, it, expect } from "vitest";
import { withLogo, logoUrl } from "@/notify/brand";

describe("withLogo", () => {
  it("puts the logo first and is idempotent", () => {
    process.env.PORTAL_BASE_URL = "https://portal.example.com/";
    const once = withLogo("<p>Hi</p>");
    expect(once.startsWith("<!--bc-logo-->")).toBe(true);
    expect(once).toContain('src="https://portal.example.com/brand/book-clarity-logo.png"');
    expect(once.endsWith("<p>Hi</p>")).toBe(true);
    expect(withLogo(once)).toBe(once);
    expect(logoUrl()).toBe("https://portal.example.com/brand/book-clarity-logo.png");
  });
});
