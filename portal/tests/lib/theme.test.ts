import { describe, expect, it } from "vitest";
import { themeFromCookie } from "@/lib/theme";

describe("theme cookie", () => {
  it("is light unless dark was chosen", () => {
    expect(themeFromCookie(undefined)).toBe("light");
    expect(themeFromCookie("")).toBe("light");
    expect(themeFromCookie("purple")).toBe("light");
    expect(themeFromCookie("light")).toBe("light");
    expect(themeFromCookie("dark")).toBe("dark");
  });
});
