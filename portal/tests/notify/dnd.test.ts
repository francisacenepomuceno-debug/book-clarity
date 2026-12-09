import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { dndBlock } from "@/notify/dnd";
import { resetDb } from "../helpers/db";

const DND = 'email: GHL /conversations/messages failed (400): {"message":"Cannot send message as DND is active for Email.","canonicalCode":"CONVERSATIONS_MSG_DND_ACTIVE_EMAIL"} (1 attempt)';
const now = new Date("2026-12-09T15:00:00Z");
let clientId: string;
const note = (key: string, status: string, ago: number, extra: Record<string, unknown> = {}) =>
  db.notification.create({ data: { key, kind: "x", clientId, status, createdAt: new Date(now.getTime() - ago * 3600_000), ...extra } });

beforeEach(async () => {
  await resetDb();
  clientId = (await db.client.create({ data: { name: "Hubner LLC", email: "h@x.test" } })).id;
});

describe("dndBlock", () => {
  it("flags a client whose latest email failed because DND is on", async () => {
    await note("a", "FAILED", 30, { error: DND });
    expect(await dndBlock(clientId, now)).toMatchObject({ channels: ["email"] });
  });
  it("clears once an email goes through afterwards", async () => {
    await note("a", "FAILED", 30, { error: DND });
    await note("b", "SENT", 5, { channels: "email,sms" });
    expect(await dndBlock(clientId, now)).toBeNull();
  });
  it("is not cleared by a text going through, and ignores other failures and old ones", async () => {
    await note("a", "FAILED", 30, { error: DND });
    await note("b", "SENT", 5, { channels: "sms" });
    expect(await dndBlock(clientId, now)).toMatchObject({ channels: ["email"] });
    await resetDb();
    clientId = (await db.client.create({ data: { name: "Other", email: "o@x.test" } })).id;
    await note("c", "FAILED", 5, { error: "email: timeout" });
    await note("d", "FAILED", 24 * 90, { error: DND });
    expect(await dndBlock(clientId, now)).toBeNull();
  });
});
