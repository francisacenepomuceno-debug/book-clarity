import { db } from "@/lib/db";
import { driveConfigured, ensureFolder, receiptsFolderId, uploadPdf } from "@/drive/google";
import { receiptPdf, type ReceiptView } from "@/receipts/pdf";
import { fileSafe, type ReceiptLine } from "@/receipts/lines";
import { formatUsd } from "@/lib/money";

const MAX_ATTEMPTS = 20;

/** The PDF for a saved receipt. */
export async function receiptPdfFor(receiptId: string): Promise<{ bytes: Uint8Array; filename: string } | null> {
  const r = await db.receipt.findUnique({ where: { id: receiptId }, include: { invoice: { include: { client: true } } } });
  const c = r?.invoice.client;
  if (!r || !c) return null;
  const clientName = c.companyName || c.name;
  const view: ReceiptView = {
    clientName,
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
  const r = await db.receipt.findUnique({ where: { id: receiptId }, include: { invoice: { include: { client: true } } } });
  const c = r?.invoice.client;
  if (!r || !c) return "failed";
  if (r.driveUploadedAt) return "already";
  if (!driveConfigured()) return "not_configured";
  try {
    let folder = c.driveFolderId;
    if (!folder) {
      folder = await ensureFolder(receiptsFolderId(), fileSafe(c.companyName || c.name) || "Client");
      await db.client.update({ where: { id: c.id }, data: { driveFolderId: folder } });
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
