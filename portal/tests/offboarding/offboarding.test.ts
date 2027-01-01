import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { resetDb } from "../helpers/db";
import { listOffboardings, setCheck, startOffboarding, updateDetails, withdrawOffboarding } from "@/offboarding/offboarding";
import { ALL_ITEM_IDS, STAGES, currentStage, parseChecks, progress } from "@/domain/offboarding";

async function client() {
  return db.client.create({ data: { name: "Sample Person", companyName: "Example Co LLC", email: "sample@example.com" } });
}
const start = (clientId: string, over: Record<string, string> = {}) => startOffboarding({ clientId, requestedOn: "2026-12-20", refund: "NO_REFUND", ...over }, null);

describe("offboarding stages", () => {
  it("has the five stages in order, with every checklist item", () => {
    expect(STAGES.map((s) => s.label)).toEqual(["Confirm the terms", "Tell the team", "Finish the books", "Send the handoff package to the client", "Close out"]);
    expect(ALL_ITEM_IDS).toHaveLength(2 + 3 + 4 + 4 + 6);
  });
  it("is at the first stage with an item left, and done when all are ticked", () => {
    expect(currentStage({})).toBe("terms");
    const at = { at: "2026-12-20T00:00:00.000Z", by: null };
    const all = Object.fromEntries(ALL_ITEM_IDS.map((i) => [i, at]));
    expect(currentStage(all)).toBe("done");
    const { "books.apar": _x, ...missing } = all;
    expect(currentStage(missing)).toBe("books");
    expect(progress(missing).map((p) => p.state)).toEqual(["done", "done", "current", "done", "done"]);
  });
  it("drops unknown items when reading stored checks", () => {
    expect(parseChecks({ "terms.notice": { at: "2026-12-20T00:00:00.000Z", by: "u1" }, "bogus.item": { at: "x" } })).toEqual({ "terms.notice": { at: "2026-12-20T00:00:00.000Z", by: "u1" } });
  });
});

describe("offboarding", () => {
  beforeEach(resetDb);

  it("starts with the request day and the refund choice, and audits it", async () => {
    const c = await client();
    expect(await start(c.id, { refund: "REFUND", refundNote: " full month ", lastCloseMonth: "2027-01", lastServiceDate: "2027-01-31" })).toEqual({ ok: true });
    const o = await db.offboarding.findFirstOrThrow();
    expect(o).toMatchObject({ clientId: c.id, refund: "REFUND", refundNote: "full month", lastCloseMonth: "2027-01" });
    expect(o.requestedAt.toISOString().slice(0, 10)).toBe("2026-12-20");
    expect(await db.auditLog.count({ where: { action: "offboarding_started" } })).toBe(1);
  });

  it("refuses bad input and a second open offboarding for the same client", async () => {
    const c = await client();
    expect(await start(c.id, { refund: "MAYBE" })).toMatchObject({ ok: false });
    expect(await start(c.id, { requestedOn: "" })).toMatchObject({ ok: false });
    expect(await start(c.id, { requestedOn: "2999-01-01" })).toMatchObject({ ok: false });
    expect(await start(c.id, { lastCloseMonth: "January" })).toMatchObject({ ok: false });
    expect(await start("nope")).toMatchObject({ ok: false });
    expect(await start(c.id)).toEqual({ ok: true });
    expect(await start(c.id)).toMatchObject({ ok: false, error: expect.stringContaining("already") });
  });

  it("ticks items, finishes when all are ticked, and reopens when one is unticked", async () => {
    const c = await client();
    await start(c.id);
    const o = await db.offboarding.findFirstOrThrow();
    expect(await setCheck(o.id, "bogus", true, null)).toMatchObject({ ok: false });
    for (const i of ALL_ITEM_IDS) expect(await setCheck(o.id, i, true, null)).toEqual({ ok: true });
    expect((await db.offboarding.findUniqueOrThrow({ where: { id: o.id } })).completedAt).not.toBeNull();
    await setCheck(o.id, "closeout.archive", false, null);
    expect((await db.offboarding.findUniqueOrThrow({ where: { id: o.id } })).completedAt).toBeNull();
    const { active } = await listOffboardings();
    expect(active[0]).toMatchObject({ stage: "closeout", clientName: "Example Co LLC", contactName: "Sample Person" });
  });

  it("updates the details and can be called off, after which a new one can start", async () => {
    const c = await client();
    await start(c.id);
    const o = await db.offboarding.findFirstOrThrow();
    expect(await updateDetails(o.id, { lastServiceDate: "2027-01-31", lastCloseMonth: "2027-01", ownerUserId: "", notes: " keep QBO read-only " }, null)).toEqual({ ok: true });
    expect(await updateDetails(o.id, { lastServiceDate: "tomorrow", lastCloseMonth: "", ownerUserId: "", notes: "" }, null)).toMatchObject({ ok: false });
    expect(await db.offboarding.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ lastCloseMonth: "2027-01", notes: "keep QBO read-only" });
    expect(await withdrawOffboarding(o.id, null)).toMatchObject({ ok: true, kept: 0, ended: 0 });
    expect(await withdrawOffboarding(o.id, null)).toMatchObject({ ok: false });
    expect(await setCheck(o.id, "terms.notice", true, null)).toMatchObject({ ok: false });
    const l = await listOffboardings();
    expect(l.active).toHaveLength(0);
    expect(l.recent).toHaveLength(1);
    expect(await start(c.id)).toEqual({ ok: true });
  });
});
