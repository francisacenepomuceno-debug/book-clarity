import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { ghlTokenProblem } from "@/notify/ghlHealth";
import { resetDb } from "../helpers/db";

const now = new Date("2027-01-01T15:00:00Z");
const at = (iso: string) => new Date(iso);
const failed = (key: string, createdAt: Date, error: string) => db.notification.create({ data: { key, kind: "payment_receipt", status: "FAILED", error, createdAt } });
const sent = (key: string, sentAt: Date) => db.notification.create({ data: { key, kind: "payment_receipt", status: "SENT", sentAt, createdAt: sentAt } });
const E401 = 'GHL /conversations/messages failed (401): {"statusCode":401,"message":"Invalid Private Integration token"}';

beforeEach(resetDb);

describe("GHL token problem", () => {
  it("is quiet with no failures", async () => {
    expect(await ghlTokenProblem(now)).toBeNull();
  });

  it("shows when messages failed with a 401 and nothing has sent since", async () => {
    await failed("a", at("2026-12-31T17:00:00Z"), E401);
    await failed("b", at("2026-12-31T18:00:00Z"), E401);
    await sent("old", at("2026-12-31T12:00:00Z"));
    expect(await ghlTokenProblem(now)).toEqual({ since: at("2026-12-31T17:00:00Z"), failed: 2 });
  });

  it("clears itself once a message goes out after the last failure", async () => {
    await failed("a", at("2026-12-31T17:00:00Z"), E401);
    await sent("new", at("2027-01-01T10:00:00Z"));
    expect(await ghlTokenProblem(now)).toBeNull();
  });

  it("ignores other failures and failures older than a week", async () => {
    await failed("dnd", at("2026-12-31T17:00:00Z"), "email: contact is DND");
    await failed("old", at("2026-12-20T17:00:00Z"), E401);
    expect(await ghlTokenProblem(now)).toBeNull();
  });
});
