import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { db } from "@/lib/db";
import { resetDb } from "../helpers/db";
import { openInvoiceDue } from "@/reports/biweekly";

async function inv(id: string, sub: string, o: { status?: string; dueAt?: Date | null; kind?: "SUBSCRIPTION" | "ONBOARDING" }) {
  await db.invoice.create({ data: { stripeInvoiceId: id, stripeSubscriptionId: sub, status: o.status ?? "open", subtotalCents: 10000, totalCents: 10300, periodStart: new Date("2026-12-23T00:00:00Z"), periodEnd: new Date("2027-01-23T00:00:00Z"), dueAt: o.dueAt === undefined ? new Date("2027-01-06T17:00:00Z") : o.dueAt, kind: o.kind ?? "SUBSCRIPTION" } });
}

describe("openInvoiceDue", () => {
  beforeEach(resetDb);
  it("returns the earliest due date of unpaid emailed subscription invoices", async () => {
    await inv("in_1", "sub_a", { dueAt: new Date("2027-01-20T17:00:00Z") });
    await inv("in_2", "sub_a", { dueAt: new Date("2027-01-06T17:00:00Z") });
    const m = await openInvoiceDue(["sub_a", "sub_b"]);
    expect(m.get("sub_a")?.toISOString().slice(0, 10)).toBe("2027-01-06");
    expect(m.has("sub_b")).toBe(false);
  });
  it("ignores paid invoices, invoices with no due date, onboarding fees and other subscriptions", async () => {
    await inv("in_p", "sub_a", { status: "paid" });
    await inv("in_n", "sub_a", { dueAt: null });
    await inv("in_o", "sub_a", { kind: "ONBOARDING" });
    await inv("in_x", "sub_z", {});
    expect((await openInvoiceDue(["sub_a"])).size).toBe(0);
  });
});
