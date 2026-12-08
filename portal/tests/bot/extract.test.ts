import { describe, expect, it } from "vitest";
import { extractContactName, extractEmails } from "../../bot/lead-finder/extract";

describe("extractEmails", () => {
  it("finds mailto and plain-text emails", () => {
    const html = `<a href="mailto:Info@acme.com">mail</a> call or write sales@acme.com today`;
    expect(extractEmails(html, "acme.com").sort()).toEqual(["info@acme.com", "sales@acme.com"]);
  });
  it("ignores asset names, placeholders and no-reply addresses", () => {
    const html = `<img src="logo@2x.png"> you@yourdomain.com name@example.com noreply@acme.com no-reply@acme.com donotreply@acme.com`;
    expect(extractEmails(html, "acme.com")).toEqual([]);
  });
  it("does not decode obfuscated [at] addresses", () => {
    expect(extractEmails("info [at] acme.com", "acme.com")).toEqual([]);
  });
  it("ranks same-domain addresses above free-mail ones", () => {
    const html = `acmeroofing@gmail.com owner@acmeroofing.com`;
    expect(extractEmails(html, "acmeroofing.com")).toEqual(["owner@acmeroofing.com", "acmeroofing@gmail.com"]);
  });
  it("de-duplicates", () => {
    expect(extractEmails("a@acme.com A@ACME.com", "acme.com")).toEqual(["a@acme.com"]);
  });
});

describe("extractEmails: junk from page builders", () => {
  it("drops Sentry/Wix DSN addresses", () => {
    expect(extractEmails("https://605a1b2c3d4e5f60718293a4b5c6d7e8@sentry-next.wixpress.com/68 x@o1.ingest.sentry.io", "acme.com")).toEqual([]);
  });
  it("strips URL-encoded and JSON-escaped prefixes", () => {
    expect(extractEmails("mailto:%20info@acme.com", "acme.com")).toEqual(["info@acme.com"]);
    expect(extractEmails("\\u003einfo@acme.com", "acme.com")).toEqual(["info@acme.com"]);
  });
});

describe("extractContactName", () => {
  it("does not take navigation text as a name", () => {
    expect(extractContactName("<a>Contact Us Today</a>")).toBeUndefined();
    expect(extractContactName("<a>Contact Us</a><h1>Free Roof Quote</h1>")).toBeUndefined();
  });
  it("reads a labelled owner or contact", () => {
    expect(extractContactName("<p>Owner: Jane Smith</p>")).toBe("Jane Smith");
    expect(extractContactName("<p>Contact Jane Smith today</p>")).toBe("Jane Smith");
  });
  it("returns undefined when nothing is labelled", () => {
    expect(extractContactName("<p>We build roofs.</p>")).toBeUndefined();
  });
});
