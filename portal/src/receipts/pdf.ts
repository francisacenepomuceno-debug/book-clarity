import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { logoPngBytes, LOGO_ASPECT } from "@/brand/logo";
import { ansi } from "@/reports/export";
import { formatUsd } from "@/lib/money";
import { fmtDate } from "@/lib/format";
import { nextPaymentText, type ReceiptLine } from "@/receipts/lines";

export type ReceiptView = {
  clientName: string;
  paidOn: Date;
  amountCents: number;
  paidWith: string;
  invoiceNumber: string | null;
  description: string;
  periodLabel: string | null;
  lines: ReceiptLine[];
  nextChargeOn: Date | null;
  nextChargeCents: number | null;
  nextIsFirstBill: boolean;
};

/** One-page printable receipt (US Letter) with the Book Clarity logo. */
export async function receiptPdf(r: ReceiptView): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Receipt - ${r.clientName}`);
  doc.setAuthor("Book Clarity, LLC");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const [W, H, M] = [612, 792, 56];
  const ink = rgb(0.106, 0.122, 0.141);
  const muted = rgb(0.357, 0.396, 0.451);
  const rule = rgb(0.89, 0.9, 0.918);
  const panel = rgb(0.965, 0.969, 0.984);
  const page = doc.addPage([W, H]);
  let y = H - M;

  const logo = await doc.embedPng(logoPngBytes());
  const lw = 170;
  page.drawImage(logo, { x: M, y: y - lw / LOGO_ASPECT, width: lw, height: lw / LOGO_ASPECT });
  y -= lw / LOGO_ASPECT + 34;

  page.drawText("Payment receipt", { x: M, y, size: 22, font: bold, color: ink });
  y -= 22;
  page.drawText(ansi(`Thank you, ${r.clientName}. We received your payment.`), { x: M, y, size: 11, font, color: muted });
  y -= 30;

  // Summary card
  const rows: [string, string][] = [
    ["Amount paid", formatUsd(r.amountCents)],
    ["Date paid", fmtDate(r.paidOn)],
    ["Paid with", r.paidWith],
    ...(r.invoiceNumber ? ([["Invoice", r.invoiceNumber]] as [string, string][]) : []),
  ];
  const cardH = rows.length * 20 + 20;
  page.drawRectangle({ x: M, y: y - cardH, width: W - 2 * M, height: cardH, color: panel });
  let cy = y - 24;
  for (const [k, v] of rows) {
    page.drawText(ansi(k), { x: M + 16, y: cy, size: 11, font, color: muted });
    const f = k === "Amount paid" ? bold : font;
    const t = ansi(v);
    page.drawText(t, { x: W - M - 16 - f.widthOfTextAtSize(t, 11), y: cy, size: 11, font: f, color: ink });
    cy -= 20;
  }
  y -= cardH + 30;

  // Line items
  for (const l of r.lines) {
    page.drawText(ansi(l.label), { x: M, y, size: 11, font, color: ink });
    const amt = formatUsd(l.cents);
    page.drawText(amt, { x: W - M - font.widthOfTextAtSize(amt, 11), y, size: 11, font, color: ink });
    y -= 14;
    if (l.detail) {
      page.drawText(ansi(l.detail), { x: M, y, size: 9, font, color: muted });
      y -= 12;
    }
    page.drawLine({ start: { x: M, y: y - 4 }, end: { x: W - M, y: y - 4 }, thickness: 0.5, color: rule });
    y -= 14;
  }
  page.drawLine({ start: { x: M, y: y + 6 }, end: { x: W - M, y: y + 6 }, thickness: 1.2, color: ink });
  y -= 10;
  page.drawText("Total paid", { x: M, y, size: 13, font: bold, color: ink });
  const total = formatUsd(r.amountCents);
  page.drawText(total, { x: W - M - bold.widthOfTextAtSize(total, 13), y, size: 13, font: bold, color: ink });
  y -= 34;

  const next = nextPaymentText(r);
  if (next) {
    page.drawText(ansi(next), { x: M, y, size: 11, font, color: ink });
    y -= 26;
  }
  page.drawText("Questions about this payment? Reply to the email this receipt came with, or contact Book Clarity.", { x: M, y, size: 9, font, color: muted });
  page.drawText("Book Clarity, LLC", { x: M, y: M - 10, size: 9, font: bold, color: muted });
  return doc.save();
}
