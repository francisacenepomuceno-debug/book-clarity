import { db } from "@/lib/db";
import { driveConfigured, ensureFolder, receiptsFolderId, savedFolderUsable, uploadPdf } from "@/drive/google";
import { receiptPdf, type ReceiptView } from "@/receipts/pdf";
import { fileSafe, type ReceiptLine } from "@/receipts/lines";
import { formatUsd } from "@/lib/money";

const MAX_ATTEMPTS = 20;
const ACE_SETTING = "ace";

/** Who a receipt is for, and where their Drive folder id is kept: a client's own record, or ACE's settings. */
type Payer = { name: string; folderId: string | null; saveFolder: (id: string) => Promise<void> };

async function payerOf(r: { clientId: string | null; batchId: string | null }): Promise<Payer | null> {
  if (r.clientId) {
    const c = await db.client.findUnique({ where: { id: r.clientId } });
    if (!c) return null;
    return { name: c.companyName || c.name, folderId: c.driveFolderId, saveFolder: async (id) => void (await db.client.update({ where: { id: c.id }, data: { driveFolderId: id } })) };
  }
  if (r.batchId) {
    const row = await db.setting.findUnique({ where: { key: ACE_SETTING } });
    const value = (row?.value ?? {}) as Record<string, unknown>;
    return {
      name: "ACE",
      folderId: typeof value.driveFolderId === "string" ? value.driveFolderId : null,
      saveFolder: async (id) => {
        const next = { ...value, driveFolderId: id };
        await db.setting.upsert({ where: { key: ACE_SETTING }, create: { key: ACE_SETTING, value: next }, update: { value: next } });
      },
    };
  }
  return null;
}

/** The PDF for a saved receipt. */
export async function receiptPdfFor(receiptId: string): Promise<{ bytes: Uint8Array; filename: string } | null> {
  const r = await db.receipt.findUnique({ where: { id: receiptId } });
  const payer = r ? await payerOf(r) : null;
  if (!r || !payer) return null;
  const view: ReceiptView = {
    clientName: payer.name,
    paidOn: r.paidOn,
    amountCents: r.amountCents,
    paidWith: r.paidWith,
    invoiceNumber: r.invoiceNumber,
    description: r.description,
    periodLabel: r.periodLabel,
    lines: r.lines as unknown as ReceiptLine[],
    nextChargeOn: r.nextChargeOn,
    nextChargeCents: r.nextChargeCents,
    nextIsFirstBill: r.nextIsFirstBill,
  };
  const ymd = r.paidOn.toLocaleDateString("en-CA", { timeZone: process.env.BUSINESS_TZ ?? "America/New_York" });
  const what = fileSafe(r.description.replace(/^Monthly package: /, "") || "Payment");
  return { bytes: await receiptPdf(view), filename: `${ymd} Receipt - ${what} - ${formatUsd(r.amountCents)}.pdf` };
}

/**
 * Files one receipt as a PDF in the client's own folder inside the receipts folder in Google Drive. Never throws:
 * a failure is recorded on the receipt and retried by the daily job.
 */
export async function fileReceiptToDrive(receiptId: string): Promise<"filed" | "already" | "not_configured" | "failed"> {
  const r = await db.receipt.findUnique({ where: { id: receiptId } });
  const payer = r ? await payerOf(r) : null;
  if (!r || !payer) return "failed";
  if (r.driveUploadedAt) return "already";
  if (!driveConfigured()) return "not_configured";
  try {
    // A saved folder is reused only while it is still in the receipts drive (not the bin, not left in the old My Drive).
    let folder = payer.folderId && (await savedFolderUsable(payer.folderId, receiptsFolderId())) ? payer.folderId : null;
    if (!folder) {
      folder = await ensureFolder(receiptsFolderId(), fileSafe(payer.name) || "Client");
      await payer.saveFolder(folder);
    }
    const pdf = await receiptPdfFor(r.id);
    if (!pdf) return "failed";
    const fileId = await uploadPdf(folder, pdf.filename, pdf.bytes);
    await db.receipt.update({ where: { id: r.id }, data: { driveFileId: fileId, driveUploadedAt: new Date(), driveError: null, driveAttempts: { increment: 1 } } });
    return "filed";
  } catch (e) {
    await db.receipt.update({ where: { id: r.id }, data: { driveError: (e as Error).message.slice(0, 300), driveAttempts: { increment: 1 } } });
    return "failed";
  }
}

/** Files receipts that aren't in Drive yet (oldest first), a small batch at a time. */
export async function fileWaitingReceipts(limit = 25): Promise<{ filed: number; failed: number; waiting: number }> {
  if (!driveConfigured()) return { filed: 0, failed: 0, waiting: await db.receipt.count({ where: { driveUploadedAt: null } }) };
  // Receipts that failed only because service accounts have no storage of their own (before the receipts moved to a
  // shared drive) get a fresh start.
  await db.receipt.updateMany({ where: { driveUploadedAt: null, driveError: { contains: "storage quota" } }, data: { driveAttempts: 0, driveError: null } });
  const rows = await db.receipt.findMany({ where: { driveUploadedAt: null, driveAttempts: { lt: MAX_ATTEMPTS } }, orderBy: { paidOn: "asc" }, take: limit, select: { id: true } });
  let filed = 0;
  let failed = 0;
  for (const r of rows) {
    const out = await fileReceiptToDrive(r.id);
    if (out === "filed") filed++;
    else if (out === "failed") failed++;
  }
  return { filed, failed, waiting: await db.receipt.count({ where: { driveUploadedAt: null } }) };
}
