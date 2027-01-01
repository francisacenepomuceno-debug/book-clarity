import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { issueBatchReceipt } from "@/receipts/ace";
import { backfillReceipts } from "@/receipts/issue";
import { fileWaitingReceipts } from "@/receipts/drive";
import { onBatchInvoicePaid } from "@/ace/batches";
import { resetDb } from "../helpers/db";

const sent = vi.hoisted(() => ({ list: [] as { key: string; kind: string; email?: { subject: string; html: string }; to: { name: string; email?: string | null } }[] }));
vi.mock("@/notify/send", () => ({
  sendNotice: vi.fn(async (n: (typeof sent.list)[number]) => {
    if (sent.list.some((s) => s.key === n.key)) return "DUPLICATE";
    sent.list.push(n);
    return "SENT";
  }),
}));
const drive = vi.hoisted(() => ({ configured: true, folders: [] as string[], uploads: [] as { folder: string; name: string }[] }));
vi.mock("@/drive/google", () => ({
  driveConfigured: () => drive.configured,
  receiptsFolderId: () => "root",
  savedFolderUsable: vi.fn(async (id: string) => !id.startsWith("stale-")),
  ensureFolder: vi.fn(async (_p: string, name: string) => { drive.folders.push(name); return `folder-${name}`; }),
  uploadPdf: vi.fn(async (folder: string, name: string) => { drive.uploads.push({ folder, name }); return `file-${drive.uploads.length}`; }),
}));
vi.mock("@/stripe/client", () => ({ getStripe: () => ({}) }));
vi.mock("@/stripe/deps", () => ({ getPaidMethod: vi.fn(async () => ({ type: "us_bank_account", funding: null, chargeId: null, label: "Bank account ending 6789" })) }));
vi.mock("@/ace/slots", () => ({ postAceCommissionsForBatch: vi.fn(async () => undefined) }));

let packageId: string;
async function batch(o: { paid?: boolean; cardFeeCents?: number; paidVia?: "STRIPE" | "OUT_OF_BAND"; method?: string } = {}) {
  const b = await db.aceBatch.create({
    data: { purchasedAt: new Date("2026-11-01"), totalCents: 2 * 200000, createdById: "u", ...(o.paid === false ? {} : { paidAt: new Date("2026-11-20T15:00:00Z"), paidVia: o.paidVia ?? "OUT_OF_BAND", paymentMethod: o.method ?? "check" }), cardFeeCents: o.cardFeeCents ?? 0 },
  });
  await db.aceBatchLine.create({ data: { batchId: b.id, packageId, quantity: 2, unitPriceCents: 200000 } });
  return b;
}

beforeEach(async () => {
  await resetDb();
  sent.list = [];
  drive.configured = true; drive.folders = []; drive.uploads = [];
  process.env.PORTAL_BASE_URL = "https://portal.test";
  process.env.AUTH_SECRET = "test-secret-test-secret-test-secret";
  packageId = (await db.package.create({ data: { name: "Essentials", monthlyPriceCents: 32000, onboardingFeeCents: 50000 } })).id;
  await db.setting.create({ data: { key: "ace", value: { contactEmail: "billing@ace.test" } } });
});

describe("ACE batch receipts", () => {
  it("creates the receipt once, emails ACE's billing contact, and files it in ACE's own Drive folder", async () => {
    const b = await batch({ paidVia: "STRIPE" });
    const ctx = { stripeInvoice: { number: "ACE-7", hosted_invoice_url: "https://invoice.stripe.test/i/7" } as Stripe.Invoice, paid: { type: "us_bank_account", label: "Bank account ending 6789" }, sendEmail: true };
    expect(await issueBatchReceipt(b.id, ctx)).toBe("created");
    expect(await issueBatchReceipt(b.id, ctx)).toBe("exists");
    expect(sent.list).toHaveLength(1);
    const e = sent.list[0];
    expect(e.key).toBe(`receipt:batch:${b.id}`);
    expect(e.to.email).toBe("billing@ace.test");
    expect(e.email!.subject).toBe("Receipt: your Book Clarity payment of $4,000.00");
    expect(e.email!.html).toContain("2 × Essentials");
    expect(e.email!.html).toContain("Bank account ending 6789");
    expect(e.email!.html).toContain("ACE-7");
    const r = await db.receipt.findUniqueOrThrow({ where: { batchId: b.id } });
    expect(r.amountCents).toBe(400000);
    expect(r.invoiceId).toBeNull();
    expect(r.clientId).toBeNull();
    expect(r.driveUploadedAt).not.toBeNull();
    expect(drive.folders).toEqual(["ACE"]);
    expect(drive.uploads).toHaveLength(1);
    expect(drive.uploads[0]).toEqual({ folder: "folder-ACE", name: "2026-11-20 Receipt - ACE package purchase - $4,000.00.pdf" });
    // The folder is remembered for the next ACE receipt.
    expect(((await db.setting.findUniqueOrThrow({ where: { key: "ace" } })).value as { driveFolderId?: string; contactEmail?: string })).toEqual({ contactEmail: "billing@ace.test", driveFolderId: "folder-ACE" });
  });

  it("shows the 3% card fee as its own line and counts it in the total", async () => {
    const b = await batch({ paidVia: "STRIPE", cardFeeCents: 12000 });
    await issueBatchReceipt(b.id, { paid: { type: "card", label: "Visa ending 4242" }, sendEmail: true });
    const r = await db.receipt.findUniqueOrThrow({ where: { batchId: b.id } });
    expect(r.amountCents).toBe(412000);
    expect((r.lines as { label: string; cents: number }[]).map((l) => l.label)).toEqual(["2 × Essentials", "Credit card fee (3%)"]);
  });

  it("describes a check as paid outside the portal", async () => {
    const b = await batch({ method: "check" });
    await issueBatchReceipt(b.id, { sendEmail: false });
    expect((await db.receipt.findUniqueOrThrow({ where: { batchId: b.id } })).paidWith).toBe("check (paid outside the portal)");
  });

  it("makes no receipt, and sends nothing, for an unpaid batch", async () => {
    const b = await batch({ paid: false });
    expect(await issueBatchReceipt(b.id, { sendEmail: true })).toBe("skipped");
    expect(await db.receipt.count()).toBe(0);
    expect(sent.list).toHaveLength(0);
  });

  it("past batches go to Drive only: the catch-up makes receipts without emailing ACE", async () => {
    const b = await batch({ method: "wire" });
    expect(await backfillReceipts()).toBe(1);
    expect(await backfillReceipts()).toBe(0);
    expect(sent.list).toHaveLength(0);
    expect((await fileWaitingReceipts(25)).filed).toBe(1);
    expect(drive.uploads[0].folder).toBe("folder-ACE");
    expect((await db.receipt.findUniqueOrThrow({ where: { batchId: b.id } })).driveUploadedAt).not.toBeNull();
  });

  it("emails ACE when Stripe reports the batch paid, and a Stripe retry doesn't send a second one", async () => {
    const b = await db.aceBatch.create({ data: { purchasedAt: new Date("2026-11-01"), totalCents: 200000, createdById: "u", stripeInvoiceId: "in_ace_1" } });
    await db.aceBatchLine.create({ data: { batchId: b.id, packageId, quantity: 1, unitPriceCents: 200000 } });
    const inv = { id: "in_ace_1", number: "ACE-9", metadata: { kind: "ACE_BATCH", batchId: b.id }, status_transitions: { paid_at: Date.parse("2026-12-02T15:00:00Z") / 1000 }, lines: { data: [] } } as unknown as Stripe.Invoice;
    await onBatchInvoicePaid(inv);
    await onBatchInvoicePaid(inv);
    expect(sent.list).toHaveLength(1);
    expect(sent.list[0].email!.html).toContain("Bank account ending 6789");
    expect((await db.receipt.findUniqueOrThrow({ where: { batchId: b.id } })).invoiceNumber).toBe("ACE-9");
  });
});
