import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { backfillReceipts, issueReceipt } from "@/receipts/issue";
import { fileWaitingReceipts } from "@/receipts/drive";
import { resetDb } from "../helpers/db";

const sent = vi.hoisted(() => ({ list: [] as { key: string; kind: string; email?: { subject: string; html: string }; to: { email?: string | null } }[] }));
vi.mock("@/notify/send", () => ({
  sendNotice: vi.fn(async (n: (typeof sent.list)[number]) => {
    if (sent.list.some((s) => s.key === n.key)) return "DUPLICATE";
    sent.list.push(n);
    return "SENT";
  }),
}));
const drive = vi.hoisted(() => ({ configured: true, fail: false, folders: [] as string[], uploads: [] as { folder: string; name: string }[] }));
vi.mock("@/drive/google", () => ({
  driveConfigured: () => drive.configured,
  receiptsFolderId: () => "root",
  savedFolderUsable: vi.fn(async (id: string) => !id.startsWith("stale-")),
  ensureFolder: vi.fn(async (_p: string, name: string) => { drive.folders.push(name); return `folder-${name}`; }),
  uploadPdf: vi.fn(async (folder: string, name: string) => {
    if (drive.fail) throw new Error("Google Drive 503: down");
    drive.uploads.push({ folder, name });
    return `file-${drive.uploads.length}`;
  }),
}));

let clientId: string;
beforeEach(async () => {
  await resetDb();
  sent.list = [];
  drive.configured = true; drive.fail = false; drive.folders = []; drive.uploads = [];
  process.env.PORTAL_BASE_URL = "https://portal.test";
  process.env.AUTH_SECRET = "test-secret-test-secret-test-secret";
  const p = await db.package.create({ data: { name: "Essentials", monthlyPriceCents: 32000, onboardingFeeCents: 50000 } });
  clientId = (await db.client.create({ data: { name: "Nathan Weathersby", companyName: "ideal siding", email: "n@x.test", packageId: p.id } })).id;
});

async function paidInvoice(o: Partial<Parameters<typeof db.invoice.create>[0]["data"]> = {}) {
  return db.invoice.create({
    data: { stripeInvoiceId: `in_${Math.random()}`, clientId, status: "paid", kind: "SUBSCRIPTION", subtotalCents: 32000, cardFeeCents: 960, totalCents: 32960, amountPaidCents: 32960, paidAt: new Date("2026-12-01T15:00:00Z"), paymentMethodType: "card", cardFunding: "credit", periodStart: new Date("2026-12-01"), periodEnd: new Date("2026-12-01"), billedAt: new Date("2026-12-01T00:00:00Z"), ...o } as never,
  });
}
const stripeInv = { number: "BC-0142", hosted_invoice_url: "https://invoice.stripe.test/i/1", lines: { data: [{ period: { start: Date.parse("2026-12-01T00:00:00Z") / 1000, end: Date.parse("2027-01-01T00:00:00Z") / 1000 } }] } } as unknown as Stripe.Invoice;

describe("issuing a receipt", () => {
  it("creates it, emails the client once with a download link, and files the PDF in the client's folder", async () => {
    const inv = await paidInvoice();
    const ctx = { stripeInvoice: stripeInv, paid: { type: "card", funding: "credit", label: "Visa ending 4242" }, sendEmail: true };
    expect(await issueReceipt(inv.id, ctx)).toBe("created");
    expect(await issueReceipt(inv.id, ctx)).toBe("exists");
    expect(sent.list).toHaveLength(1);
    const e = sent.list[0];
    expect(e.key).toBe(`receipt:${inv.id}`);
    expect(e.to.email).toBe("n@x.test");
    expect(e.email!.subject).toBe("Receipt: your Book Clarity payment of $329.60");
    expect(e.email!.html).toContain("Visa ending 4242");
    expect(e.email!.html).toContain("Dec 1 – Dec 31, 2026");
    expect(e.email!.html).toContain("https://portal.test/receipt/");
    expect(e.email!.html).toContain("BC-0142");
    const r = await db.receipt.findUniqueOrThrow({ where: { invoiceId: inv.id } });
    expect(r.amountCents).toBe(32960);
    expect(r.nextChargeOn?.toISOString().slice(0, 10)).toBe("2027-01-01");
    expect(r.driveUploadedAt).not.toBeNull();
    expect(drive.folders).toEqual(["ideal siding"]);
    expect(drive.uploads).toHaveLength(1);
    expect(drive.uploads[0].name).toBe("2026-12-01 Receipt - Essentials - $329.60.pdf");
    expect((await db.client.findUniqueOrThrow({ where: { id: clientId } })).driveFolderId).toBe("folder-ideal siding");
  });

  it("a second payment reuses the client's folder", async () => {
    await issueReceipt((await paidInvoice()).id, { sendEmail: true });
    await issueReceipt((await paidInvoice({ paidAt: new Date("2027-01-01T15:00:00Z") })).id, { sendEmail: true });
    expect(drive.folders).toHaveLength(1);
    expect(drive.uploads.map((u) => u.folder)).toEqual(["folder-ideal siding", "folder-ideal siding"]);
  });

  it("ignores a saved folder that is no longer usable (left in the old My Drive, or trashed) and makes a fresh one", async () => {
    await db.client.update({ where: { id: clientId }, data: { driveFolderId: "stale-old-my-drive" } });
    await issueReceipt((await paidInvoice()).id, { sendEmail: true });
    expect(drive.folders).toEqual(["ideal siding"]);
    expect(drive.uploads.map((u) => u.folder)).toEqual(["folder-ideal siding"]);
    expect((await db.client.findUniqueOrThrow({ where: { id: clientId } })).driveFolderId).toBe("folder-ideal siding");
  });

  it("gives receipts that failed only on storage quota a fresh start", async () => {
    const r = await issueReceipt((await paidInvoice()).id, { sendEmail: false });
    await db.receipt.updateMany({ data: { driveUploadedAt: null, driveFileId: null, driveAttempts: 20, driveError: "Google Drive 403: Service Accounts do not have storage quota." } });
    const out = await fileWaitingReceipts();
    expect(out.filed).toBe(1);
    expect(r).toBeDefined();
  });

  it("a refunded fee (debit card) isn't on the receipt and the amount is what they really paid", async () => {
    const inv = await paidInvoice({ cardFunding: "debit" });
    await issueReceipt(inv.id, { paid: { type: "card", funding: "debit" }, feeRefunded: true, sendEmail: true });
    const r = await db.receipt.findUniqueOrThrow({ where: { invoiceId: inv.id } });
    expect(r.amountCents).toBe(32000);
    expect(sent.list[0].email!.subject).toContain("$320.00");
  });

  it("skips unpaid, zero-dollar and clientless invoices", async () => {
    expect(await issueReceipt((await paidInvoice({ status: "open" })).id, { sendEmail: true })).toBe("skipped");
    expect(await issueReceipt((await paidInvoice({ amountPaidCents: 0, totalCents: 0 })).id, { sendEmail: true })).toBe("skipped");
    expect(await issueReceipt((await paidInvoice({ clientId: null })).id, { sendEmail: true })).toBe("skipped");
    expect(sent.list).toHaveLength(0);
  });

  it("paid outside Stripe: says how, no Stripe link", async () => {
    const inv = await paidInvoice({ paymentMethodType: "outside", cardFunding: null, outsideMethod: "Check", cardFeeCents: 0, totalCents: 32000, amountPaidCents: 32000 });
    await issueReceipt(inv.id, { sendEmail: true });
    expect((await db.receipt.findUniqueOrThrow({ where: { invoiceId: inv.id } })).paidWith).toBe("Check (paid outside the portal)");
    expect(sent.list[0].email!.html).not.toContain("View your invoice");
  });

  it("onboarding fee receipts say when monthly billing starts", async () => {
    const inv = await paidInvoice({ kind: "ONBOARDING", cardFeeCents: 0, subtotalCents: 50000, totalCents: 50000, amountPaidCents: 50000 });
    await issueReceipt(inv.id, { sendEmail: true });
    expect(sent.list[0].email!.html).toContain("Onboarding fee");
    expect(sent.list[0].email!.html).toMatch(/Your monthly billing/);
  });
});

describe("Google Drive filing", () => {
  it("keeps the receipt and the email when Drive fails, then files it later", async () => {
    drive.fail = true;
    const inv = await paidInvoice();
    await issueReceipt(inv.id, { sendEmail: true });
    expect(sent.list).toHaveLength(1);
    let r = await db.receipt.findUniqueOrThrow({ where: { invoiceId: inv.id } });
    expect(r.driveUploadedAt).toBeNull();
    expect(r.driveError).toContain("503");
    drive.fail = false;
    expect((await fileWaitingReceipts()).filed).toBe(1);
    r = await db.receipt.findUniqueOrThrow({ where: { invoiceId: inv.id } });
    expect(r.driveUploadedAt).not.toBeNull();
    expect(r.driveError).toBeNull();
  });

  it("without Google set up the receipt waits, nothing breaks", async () => {
    drive.configured = false;
    const inv = await paidInvoice();
    await issueReceipt(inv.id, { sendEmail: true });
    expect((await db.receipt.findUniqueOrThrow({ where: { invoiceId: inv.id } })).driveUploadedAt).toBeNull();
    expect(await fileWaitingReceipts()).toMatchObject({ filed: 0, waiting: 1 });
  });

  it("past payments get receipts in Drive but no emails", async () => {
    await paidInvoice({ paidAt: new Date("2026-10-01T15:00:00Z"), backfilled: true });
    await paidInvoice({ paidAt: new Date("2026-11-01T15:00:00Z"), backfilled: true });
    expect(await backfillReceipts()).toBe(2);
    expect(sent.list).toHaveLength(0);
    expect(drive.uploads).toHaveLength(0); // filed in batches by the filer
    expect((await fileWaitingReceipts()).filed).toBe(2);
    expect(await backfillReceipts()).toBe(0);
  });
});
