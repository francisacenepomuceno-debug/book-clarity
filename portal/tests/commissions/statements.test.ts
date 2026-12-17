import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { recordPaymentCommission, recordRefundClawback } from "@/commissions/engine";
import { commissionProgress, listStatements, markStatementPaid, reopenStatement, statementLines } from "@/commissions/statements";
import { monthOf } from "@/domain/commission";
import { PAYOUT_METHODS, addCommissionLine, assignOwnerToAceClients, unassignedClients, moveCommissionLine, removeCommissionLine, setExecutivePayout } from "@/commissions/splits";
import { monthlyBreakdown } from "@/commissions/breakdown";
import { commissionStatementPdf } from "@/commissions/statementPdf";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const OWNER = { user: { id: "owner1", email: "o@x.co", name: "Owner", role: "OWNER", totpEnabled: true }, twoFactorVerified: true };
const ADMIN = { user: { id: "admin1", email: "a@x.co", name: "Alex", role: "ADMIN", totpEnabled: false }, twoFactorVerified: false };

let clientId: string;
let jose: string;
let n = 0;
async function pay(paidAt: string) {
  n += 1;
  const inv = await db.invoice.create({
    data: {
      stripeInvoiceId: `in_${n}`, clientId, status: "paid", kind: "SUBSCRIPTION",
      subtotalCents: 80000, totalCents: 80000, amountPaidCents: 80000, paidAt: new Date(paidAt),
      periodStart: new Date(paidAt), periodEnd: new Date(paidAt),
    },
  });
  await recordPaymentCommission(inv.id);
  return inv;
}

beforeEach(async () => {
  await resetDb();
  n = 0;
  sessionRef.current = OWNER;
  clientId = (await db.client.create({ data: { name: "Acme LLC", stripeCustomerId: "cus_1", status: "CURRENT" } })).id;
  jose = (await db.executive.create({ data: { name: "Jose" } })).id;
  await db.commissionShare.create({ data: { clientId, executiveId: jose, rateBp: 1000, effectiveFrom: new Date("2026-01-01"), createdById: "u" } });
});

describe("undo mark paid", () => {
  it("puts a month marked paid by mistake back to unpaid, keeps its lines, and can be marked paid again", async () => {
    await pay("2026-10-05T15:00:00Z");
    expect(await markStatementPaid(jose, "2026-10", new Date("2026-11-02T15:00:00Z"), { method: "Zelle", reference: "T1" })).toEqual({ ok: true });
    expect((await listStatements()).find((r) => r.month === "2026-10")).toMatchObject({ status: "PAID", paidMethod: "Zelle" });

    expect(await reopenStatement(jose, "2026-10")).toEqual({ ok: true });
    const row = (await listStatements()).find((r) => r.month === "2026-10")!;
    expect(row).toMatchObject({ status: "OPEN", paidAt: null, totalCents: 8000, lineCount: 1, paidMethod: null });
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "commission_statement_reopened" } });
    expect(audit.before).toMatchObject({ status: "PAID", totalCents: 8000, paidMethod: "Zelle", paidReference: "T1" });

    expect(await reopenStatement(jose, "2026-10")).toEqual({ ok: false, error: "That month isn't marked paid." });
    expect(await markStatementPaid(jose, "2026-10", new Date("2026-11-03T15:00:00Z"))).toEqual({ ok: true });
  });

  it("is only for the Super Admin and Owners", async () => {
    await pay("2026-10-05T15:00:00Z");
    await markStatementPaid(jose, "2026-10", new Date("2026-11-02T15:00:00Z"));
    sessionRef.current = ADMIN;
    expect((await reopenStatement(jose, "2026-10")).ok).toBe(false);
    sessionRef.current = OWNER;
    expect((await listStatements()).find((r) => r.month === "2026-10")?.status).toBe("PAID");
  });
});

describe("statements", () => {
  it("one row per executive and month, newest first", async () => {
    await pay("2026-10-05T15:00:00Z");
    await pay("2026-10-20T15:00:00Z");
    await pay("2026-11-05T15:00:00Z");
    const rows = await listStatements();
    expect(rows.map((r) => [r.executiveName, r.month, r.totalCents, r.status, r.lineCount])).toEqual([
      ["Jose", "2026-11", 8000, "OPEN", 1],
      ["Jose", "2026-10", 16000, "OPEN", 2],
    ]);
    const lines = await statementLines(jose, "2026-10");
    expect(lines.map((l) => [l.clientName, l.kind, l.amountCents, l.windowIndex])).toEqual([
      ["Acme LLC", "EARNED", 8000, 1],
      ["Acme LLC", "EARNED", 8000, 2],
    ]);
  });

  it("a paid month is locked: a later refund lands in the next open month", async () => {
    const oct = await pay("2026-10-05T15:00:00Z");
    await pay("2026-10-20T15:00:00Z");
    expect(await markStatementPaid(jose, "2026-10", new Date("2026-11-02T15:00:00Z"))).toEqual({ ok: true });
    await recordRefundClawback(oct.id, { refundKey: "re_1", packageCents: 40000, at: new Date("2026-10-25T15:00:00Z") });

    const rows = await listStatements();
    const october = rows.find((r) => r.month === "2026-10")!;
    expect(october).toMatchObject({ status: "PAID", totalCents: 16000, lineCount: 2 });
    expect(rows.find((r) => r.month === "2026-11")).toMatchObject({ status: "OPEN", totalCents: -4000 });
    expect(await db.auditLog.count({ where: { action: "commission_statement_paid" } })).toBe(1);
  });

  it("refuses paying the current month, paying twice, an empty month, or an Admin", async () => {
    await pay("2026-10-05T15:00:00Z");
    const current = monthOf(new Date(), "America/New_York");
    expect((await markStatementPaid(jose, current, new Date())).ok).toBe(false);
    expect((await markStatementPaid(jose, "2026-10", new Date())).ok).toBe(true);
    expect((await markStatementPaid(jose, "2026-10", new Date())).ok).toBe(false);
    expect((await markStatementPaid(jose, "2026-03", new Date())).ok).toBe(false);
    sessionRef.current = ADMIN;
    await pay("2026-09-05T15:00:00Z");
    expect(await markStatementPaid(jose, "2026-09", new Date())).toEqual({ ok: false, error: "You don't have permission to do that." });
  });

  it("Admins can't read statements", async () => {
    sessionRef.current = ADMIN;
    await expect(listStatements()).rejects.toThrow(/Forbidden/);
  });
});

describe("commissionProgress", () => {
  it("counts months earned before and inside the portal", async () => {
    await db.client.update({ where: { id: clientId }, data: { commissionMonthsBeforePortal: 3 } });
    await pay("2026-10-05T15:00:00Z");
    await pay("2026-11-05T15:00:00Z");
    expect(await commissionProgress(clientId)).toEqual({
      windowMonths: 12,
      earnedMonths: 5,
      remainingMonths: 7,
      monthsBefore: 3,
      paidInPortal: 2,
      mainSubscriptionId: null,
      mainPackageName: null,
      otherPackages: [],
      split: [{ executiveName: "Jose", ratePercent: 10 }],
    });
  });

  it("keeps how an executive is paid, uses it when marking a month paid, and lets the method and transaction number be overridden", async () => {
    expect(PAYOUT_METHODS).toContain("QuickBooks Bill Pay");
    expect((await setExecutivePayout(jose, "Bitcoin", "")).ok).toBe(false);
    expect(await setExecutivePayout(jose, "Zelle", " jose@x.co ")).toEqual({ ok: true });
    expect(await db.executive.findUniqueOrThrow({ where: { id: jose } })).toMatchObject({ payoutMethod: "Zelle", payoutDetails: "jose@x.co" });
    await pay("2026-09-05T15:00:00Z");
    await pay("2026-10-05T15:00:00Z");
    await markStatementPaid(jose, "2026-09", new Date("2026-10-02T15:00:00Z"));
    expect(await db.commissionStatement.findUniqueOrThrow({ where: { executiveId_month: { executiveId: jose, month: "2026-09" } } })).toMatchObject({ paidMethod: "Zelle", paidReference: null });
    await markStatementPaid(jose, "2026-10", new Date("2026-11-02T15:00:00Z"), { method: "Check", reference: " 1042 " });
    expect(await db.commissionStatement.findUniqueOrThrow({ where: { executiveId_month: { executiveId: jose, month: "2026-10" } } })).toMatchObject({ paidMethod: "Check", paidReference: "1042" });
    expect((await listStatements()).find((r) => r.month === "2026-10")).toMatchObject({ paidMethod: "Check", paidReference: "1042" });
    await setExecutivePayout(jose, "", "ignored");
    expect(await db.executive.findUniqueOrThrow({ where: { id: jose } })).toMatchObject({ payoutMethod: null, payoutDetails: null });
    sessionRef.current = ADMIN;
    expect((await setExecutivePayout(jose, "Zelle", "")).ok).toBe(false);
  });

  it("builds a PDF statement with the logo, and nothing for a month with no lines", async () => {
    await pay("2026-10-05T15:00:00Z");
    const pdf = await commissionStatementPdf(jose, "2026-10");
    expect(pdf?.filename).toBe("commission-jose-2026-10.pdf");
    expect(Buffer.from(pdf!.bytes.slice(0, 5)).toString()).toBe("%PDF-");
    expect(Buffer.from(pdf!.bytes).includes("/Subtype /Image")).toBe(true);
    expect(await commissionStatementPdf(jose, "2026-03")).toBeNull();
    expect(await commissionStatementPdf(jose, "bad")).toBeNull();
  });

  it("an Owner can add a commission line by hand: it lands on the right month's statement with its note, doesn't use up a paid month, and can be removed while the month is open", async () => {
    const line = { executiveId: jose, clientId, date: "2026-11-10", baseCents: 95000, ratePercent: 10, note: "Aug prepayment, paid outside Stripe" };
    expect((await addCommissionLine({ ...line, note: " " })).ok).toBe(false);
    expect((await addCommissionLine({ ...line, baseCents: 0 })).ok).toBe(false);
    const r = await addCommissionLine(line);
    expect(r.ok).toBe(true);
    const lines = await statementLines(jose, "2026-11");
    expect(lines.map((l) => [l.kind, l.amountCents, l.note, l.windowIndex])).toEqual([["MANUAL", 9500, "Aug prepayment, paid outside Stripe", null]]);
    expect((await listStatements()).find((x) => x.month === "2026-11")).toMatchObject({ totalCents: 9500, lineCount: 1 });
    expect((await commissionProgress(clientId)).earnedMonths).toBe(0);
    const row = (await monthlyBreakdown("2026-11", new Date("2026-11-20T15:00:00Z"))).find((e) => e.executiveId === jose)!.groups.flatMap((g) => g.rows).find((x) => !x.expected)!;
    expect(row).toMatchObject({ commissionCents: 9500, payout: "Added by hand" });
    expect(row.notes.join(" ")).toMatch(/Aug prepayment/);
    expect(Buffer.from((await commissionStatementPdf(jose, "2026-11"))!.bytes.slice(0, 5)).toString()).toBe("%PDF-");

    sessionRef.current = ADMIN;
    expect((await addCommissionLine(line)).ok).toBe(false);
    expect((await removeCommissionLine((r as { entryId: string }).entryId)).ok).toBe(false);
    sessionRef.current = OWNER;
    expect((await removeCommissionLine((r as { entryId: string }).entryId)).ok).toBe(true);
    expect(await statementLines(jose, "2026-11")).toEqual([]);
  });

  it("refuses a manual line in a month that is already paid, and refuses to remove a payment line", async () => {
    const inv = await pay("2026-10-05T15:00:00Z");
    await markStatementPaid(jose, "2026-10", new Date("2026-11-02T15:00:00Z"));
    expect((await addCommissionLine({ executiveId: jose, clientId, date: "2026-10-20", baseCents: 95000, ratePercent: 10, note: "x" })).ok).toBe(false);
    const earned = await db.commissionEntry.findFirstOrThrow({ where: { invoiceId: inv.id } });
    expect((await removeCommissionLine(earned.id)).ok).toBe(false);
  });

  it("an Owner can move a payment line to a later open month without changing the payment or its payout number; paid months are locked", async () => {
    const sep = await pay("2026-09-12T15:00:00Z");
    const line = await db.commissionEntry.findFirstOrThrow({ where: { invoiceId: sep.id } });
    expect(line.month).toBe("2026-09");
    expect((await moveCommissionLine(line.id, "2026-09")).ok).toBe(false); // same month
    expect((await moveCommissionLine(line.id, "2999-01")).ok).toBe(false); // future
    expect(await moveCommissionLine(line.id, "2026-11")).toEqual({ ok: true });
    const moved = await db.commissionEntry.findFirstOrThrow({ where: { id: line.id } });
    expect([moved.month, moved.windowIndex, moved.amountCents, moved.occurredAt.toISOString()]).toEqual(["2026-11", 1, 8000, line.occurredAt.toISOString()]);
    expect((await listStatements()).map((r) => [r.month, r.totalCents])).toEqual([["2026-11", 8000]]);
    expect((await commissionProgress(clientId)).earnedMonths).toBe(1);

    // A paid target month, or a paid source month, refuses.
    await pay("2026-10-05T15:00:00Z");
    await markStatementPaid(jose, "2026-10", new Date("2026-11-02T15:00:00Z"));
    expect((await moveCommissionLine(line.id, "2026-10")).ok).toBe(false);
    const oct = await db.commissionEntry.findFirstOrThrow({ where: { month: "2026-10" } });
    expect((await moveCommissionLine(oct.id, "2026-11")).ok).toBe(false);
    sessionRef.current = ADMIN;
    expect((await moveCommissionLine(line.id, "2026-11")).ok).toBe(false);
  });

  it("puts every ACE client with no owner under one executive, leaves Direct clients and clients that already have an owner alone, and can't be repeated", async () => {
    const a1 = await db.client.create({ data: { name: "Ace One", type: "ACE", status: "PREPAID_ACE" } });
    const a2 = await db.client.create({ data: { name: "Ace Two", companyName: "Two LLC", type: "ACE", status: "PREPAID_ACE" } });
    const aOwned = await db.client.create({ data: { name: "Ace Owned", type: "ACE", status: "PREPAID_ACE" } });
    await db.commissionShare.create({ data: { clientId: aOwned.id, executiveId: jose, rateBp: 500, effectiveFrom: new Date("2026-01-01"), createdById: "u" } });
    const direct = await db.client.create({ data: { name: "Direct One", type: "DIRECT", status: "CURRENT" } });
    const r = await assignOwnerToAceClients({ executiveId: jose, ratePercent: 10, effectiveFrom: new Date("2026-01-01T05:00:00Z") });
    expect(r.ok && r.assigned).toBe(2);
    expect((await db.commissionShare.findMany({ where: { clientId: { in: [a1.id, a2.id] } } })).map((x) => x.rateBp)).toEqual([1000, 1000]);
    expect((await db.commissionShare.findMany({ where: { clientId: aOwned.id } })).map((x) => x.rateBp)).toEqual([500]);
    expect(await db.commissionShare.count({ where: { clientId: direct.id } })).toBe(0);
    expect((await unassignedClients()).some((c) => c.id === direct.id)).toBe(true);
    const again = await assignOwnerToAceClients({ executiveId: jose, ratePercent: 10, effectiveFrom: new Date("2026-01-01T05:00:00Z") });
    expect(again.ok && again.assigned).toBe(0);
    sessionRef.current = ADMIN;
    expect((await assignOwnerToAceClients({ executiveId: jose, ratePercent: 10, effectiveFrom: new Date("2026-01-01") })).ok).toBe(false);
  });
});

describe("package commission terms (an ACE client's Growth with a Direct AP/AR next to it)", () => {
  it("sets one package's window and earlier months without touching the other", async () => {
    const { setPackageCommissionTerms } = await import("@/commissions/splits");
    const growth = await db.package.create({ data: { name: "Growth", monthlyPriceCents: 65000, onboardingFeeCents: 0 } });
    await db.client.update({ where: { id: clientId }, data: { stripeSubscriptionId: "sub_g2", packageId: growth.id, commissionMonthsBeforePortal: 7 } });
    await db.clientSubscription.createMany({ data: [
      { clientId, stripeSubscriptionId: "sub_g2", packageId: growth.id },
      { clientId, stripeSubscriptionId: "sub_g1", packageId: growth.id, commissionMonthsBeforePortal: 1, endedAt: new Date("2026-12-04") },
      { clientId, stripeSubscriptionId: "sub_arap", productName: "AR/AP", commissionMonthsBeforePortal: 6 },
    ] });
    const inv = (id: string, sub: string, at: string) => db.invoice.create({ data: { stripeInvoiceId: id, clientId, stripeSubscriptionId: sub, status: "paid", kind: "SUBSCRIPTION", subtotalCents: 65000, totalCents: 65000, amountPaidCents: 65000, paidAt: new Date(at), periodStart: new Date(at), periodEnd: new Date(at), backfilled: id === "g_oct" || id === "a_oct" } });
    await inv("g_oct", "sub_g1", "2026-10-08T15:00:00Z");
    await inv("g_nov", "sub_g1", "2026-11-17T15:00:00Z");
    await inv("a_oct", "sub_arap", "2026-10-21T15:00:00Z");
    await inv("a_nov", "sub_arap", "2026-11-19T15:00:00Z");

    const before = await commissionProgress(clientId);
    expect(before).toMatchObject({ earnedMonths: 9, windowMonths: 12 });
    expect(before.otherPackages).toMatchObject([{ packageName: "AR/AP", earnedMonths: 7, windowMonths: 12 }]);

    expect(await setPackageCommissionTerms("sub_g2", { windowMonths: 6, monthsBefore: 1 })).toEqual({ ok: true });
    const after = await commissionProgress(clientId);
    expect(after).toMatchObject({ windowMonths: 6, earnedMonths: 2, remainingMonths: 4, monthsBefore: 1, paidInPortal: 1 });
    expect(after.otherPackages).toMatchObject([{ packageName: "AR/AP", earnedMonths: 7, windowMonths: 12, remainingMonths: 5 }]);
    // The earlier subscription's months were folded into the one number.
    expect((await db.clientSubscription.findUniqueOrThrow({ where: { stripeSubscriptionId: "sub_g1" } })).commissionMonthsBeforePortal).toBe(0);
    // The other package keeps its own terms; saving it doesn't change Growth.
    expect(await setPackageCommissionTerms("sub_arap", { windowMonths: null, monthsBefore: 6 })).toEqual({ ok: true });
    expect(await commissionProgress(clientId)).toMatchObject({ windowMonths: 6, earnedMonths: 2 });
    expect(await setPackageCommissionTerms("sub_arap", { windowMonths: 13, monthsBefore: 6 })).toMatchObject({ ok: false });
  });
});
