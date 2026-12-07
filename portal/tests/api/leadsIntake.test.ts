import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { POST } from "@/app/api/leads/intake/route";
import { resetDb } from "../helpers/db";

vi.mock("@/notify/send", () => ({ sendNotice: vi.fn(async () => "SENT") }));

const call = (body: unknown, token?: string) => POST(new Request("https://portal.test/api/leads/intake", { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: typeof body === "string" ? body : JSON.stringify(body) }));

beforeEach(async () => {
  await resetDb();
  process.env.LEADS_INTAKE_TOKEN = "bot-token-123";
});

describe("POST /api/leads/intake", () => {
  it("needs the bot's token", async () => {
    expect((await call({ leads: [] })).status).toBe(401);
    expect((await call({ leads: [] }, "wrong-token")).status).toBe(401);
    delete process.env.LEADS_INTAKE_TOKEN;
    expect((await call({ leads: [] }, "bot-token-123")).status).toBe(401);
  });

  it("takes one lead or a list and reports each result", async () => {
    const one = await call({ externalId: "a1", companyName: "Valle Roofing", email: "m@valle.com", phone: "305-555-0142", state: "FL" }, "bot-token-123");
    expect(await one.json()).toMatchObject({ created: 1, duplicates: 0, rejected: 0 });
    const list = await call({ leads: [{ externalId: "a1", email: "m@valle.com", phone: "305-555-0142", companyName: "Valle Roofing", state: "FL" }, { externalId: "a2", companyName: "No Phone", email: "x@x.com", state: "FL" }] }, "bot-token-123");
    const body = await list.json();
    expect(body).toMatchObject({ created: 0, duplicates: 1, rejected: 1 });
    expect(body.results[1].reason).toMatch(/mobile/i);
    expect(await db.lead.count()).toBe(1);
  });

  it("refuses bad bodies", async () => {
    expect((await call("not json", "bot-token-123")).status).toBe(400);
    expect((await call({ leads: [] }, "bot-token-123")).status).toBe(400);
  });
});
