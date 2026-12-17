import { describe, expect, it } from "vitest";
import { aceLumpBase, batchTotals, continuationDueAt, prepaidUntil, slotUnitPriceCents } from "@/domain/ace";

const NY = "America/New_York";

describe("prepaidUntil", () => {
  it("ends the day before the same date 6 months later (end of day, business timezone)", () => {
    expect(prepaidUntil("2026-01-15", NY).toISOString()).toBe("2026-07-15T03:59:59.999Z");
  });
  it("handles the 31st", () => {
    expect(prepaidUntil("2026-01-31", NY).toISOString()).toBe("2026-07-31T03:59:59.999Z"); // end of Jul 30 NY
  });
  it("clamps to the last day of a short month", () => {
    expect(prepaidUntil("2026-08-31", NY).toISOString()).toBe("2027-02-28T04:59:59.999Z"); // end of Feb 27 NY
  });
});

describe("continuationDueAt", () => {
  it("is 60 days before the end (owner, 2026-11-20)", () => {
    const end = prepaidUntil("2026-01-15", NY);
    expect(end.getTime() - continuationDueAt(end).getTime()).toBe(60 * 24 * 3600_000);
  });
});

describe("money", () => {
  it("batch total and ACE lump base", () => {
    expect(batchTotals([{ quantity: 10, unitPriceCents: 260000 }, { quantity: 1, unitPriceCents: 500000 }])).toBe(3100000);
    expect(aceLumpBase({ monthlyListCents: 65000 })).toBe(390000);
  });
});

describe("slotUnitPriceCents", () => {
  const lines = [
    { id: "l2", packageId: "g", quantity: 1, unitPriceCents: 500 },
    { id: "l1", packageId: "g", quantity: 2, unitPriceCents: 400 },
    { id: "l3", packageId: "e", quantity: 1, unitPriceCents: 100 },
  ];
  it("gives slots of one package the batch's lines in order, so mixed prices aren't mixed up", () => {
    const slots = ["s3", "s1", "s2"];
    expect(["s1", "s2", "s3"].map((id) => slotUnitPriceCents(lines, slots, id, "g"))).toEqual([400, 400, 500]);
    expect(slotUnitPriceCents(lines, ["x"], "x", "e")).toBe(100);
  });
  it("is 0 when the package has no line", () => {
    expect(slotUnitPriceCents(lines, ["x"], "x", "none")).toBe(0);
  });
});
