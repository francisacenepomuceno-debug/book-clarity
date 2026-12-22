import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GhlError, ghlConfigured, ghlEnsureContactEmail, ghlSendMessage, ghlUpsertContact } from "@/ghl/client";

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

beforeEach(() => {
  process.env.GHL_API_TOKEN = "pit-test";
  process.env.GHL_LOCATION_ID = "loc_bc";
});
afterEach(() => {
  delete process.env.GHL_API_TOKEN;
  delete process.env.GHL_LOCATION_ID;
});

describe("GHL client", () => {
  it("is configured only with both token and location", () => {
    expect(ghlConfigured()).toBe(true);
    delete process.env.GHL_LOCATION_ID;
    expect(ghlConfigured()).toBe(false);
  });

  it("upserts a contact in Book Clarity's location", async () => {
    const f = vi.fn(async () => ok({ contact: { id: "ct_1" } }));
    expect(await ghlUpsertContact({ name: "Acme LLC", email: "a@acme.test", phone: null }, f as unknown as typeof fetch)).toBe("ct_1");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://services.leadconnectorhq.com/contacts/upsert");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ Authorization: "Bearer pit-test", Version: "2021-07-28", "Content-Type": "application/json" });
    expect(JSON.parse(String(init.body))).toEqual({ locationId: "loc_bc", name: "Acme LLC", email: "a@acme.test" });
  });

  it("sends an email or SMS through Conversations", async () => {
    const f = vi.fn(async () => ok({ messageId: "msg_1", conversationId: "cv" }));
    expect(await ghlSendMessage({ contactId: "ct_1", type: "SMS", message: "Hi" }, f as unknown as typeof fetch)).toBe("msg_1");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://services.leadconnectorhq.com/conversations/messages");
    expect(JSON.parse(String(init.body))).toEqual({ type: "SMS", contactId: "ct_1", message: "Hi" });
  });

  it("can address an email to a specific address, not the contact's primary one", async () => {
    const f = vi.fn(async () => ok({ messageId: "msg_2" }));
    await ghlSendMessage({ contactId: "ct_1", type: "Email", subject: "S", html: "<p>H</p>", emailTo: "owner@client.test" }, f as unknown as typeof fetch);
    expect(JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ type: "Email", contactId: "ct_1", subject: "S", html: "<p>H</p>", emailTo: "owner@client.test" });
  });

  it("adds an email to the contact only when it isn't already one of its emails", async () => {
    const f = vi.fn(async (_u: string, init?: RequestInit) => (init?.method === "PUT" ? ok({}) : ok({ contact: { email: "info@client.test", additionalEmails: ["old@client.test"] } })));
    expect(await ghlEnsureContactEmail("ct_1", "Owner@client.test", f as unknown as typeof fetch)).toBe("ct_1");
    const put = f.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === "PUT")!;
    expect(String(put[0])).toBe("https://services.leadconnectorhq.com/contacts/ct_1");
    expect(JSON.parse(String((put[1] as RequestInit).body))).toEqual({ additionalEmails: [{ email: "old@client.test" }, { email: "Owner@client.test" }] });
    const g = vi.fn(async () => ok({ contact: { email: "Owner@client.test" } }));
    await ghlEnsureContactEmail("ct_1", "owner@client.test", g as unknown as typeof fetch);
    expect(g).toHaveBeenCalledTimes(1);
  });

  it("uses the other contact when GHL says it already has that email", async () => {
    const dup = '{"statusCode":400,"message":"This location does not allow duplicated contacts.","meta":{"contactName":"Acme","contactId":"otzOwner123","matchingField":"additionalEmail"}}';
    const f = vi.fn(async (_u: string, init?: RequestInit) => (init?.method === "PUT" ? new Response(dup, { status: 400 }) : ok({ contact: { email: "info@client.test" } })));
    expect(await ghlEnsureContactEmail("ct_1", "owner@client.test", f as unknown as typeof fetch)).toBe("otzOwner123");
  });

  it("throws GhlError with the HTTP status", async () => {
    const f = vi.fn(async () => new Response("bad", { status: 422 }));
    await expect(ghlSendMessage({ contactId: "x", type: "Email", subject: "s", html: "h" }, f as unknown as typeof fetch)).rejects.toMatchObject({ status: 422 });
    await expect(ghlSendMessage({ contactId: "x", type: "Email", subject: "s", html: "h" }, f as unknown as typeof fetch)).rejects.toBeInstanceOf(GhlError);
  });
});
