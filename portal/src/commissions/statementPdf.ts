import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage } from "pdf-lib";
import { db } from "@/lib/db";
import { requirePermission } from "@/auth/permissions";
import { statementLines } from "@/commissions/statements";
import { ansi } from "@/reports/export";
import { formatUsd } from "@/lib/money";
import { fmtDate, fmtMonth } from "@/lib/format";

async function logoPng(): Promise<Uint8Array | null> {
  try {
    return await readFile(path.join(process.cwd(), "public", "brand", "book-clarity-logo.png"));
  } catch {
    return null;
  }
}

/** One executive's commission statement for a month as a printable PDF with the Book Clarity logo. Null if there is none. */
export async function commissionStatementPdf(executiveId: string, month: string): Promise<{ bytes: Uint8Array; filename: string } | null> {
  await requirePermission("commissions.view");
  const exec = await db.executive.findUnique({ where: { id: executiveId } });
  if (!exec || !/^\d{4}-\d{2}$/.test(month)) return null;
  const [lines, st] = await Promise.all([statementLines(executiveId, month), db.commissionStatement.findUnique({ where: { executiveId_month: { executiveId, month } } })]);
  if (lines.length === 0) return null;
  const total = st?.status === "PAID" ? st.totalCents ?? 0 : lines.reduce((n, l) => n + l.amountCents, 0);

  const doc = await PDFDocument.create();
  doc.setTitle(`Commission statement - ${exec.name} - ${fmtMonth(month)}`);
  doc.setAuthor("Book Clarity, LLC");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const [W, H, M] = [792, 612, 40]; // landscape letter, so the table has room
  const ink = rgb(0.106, 0.122, 0.141);
  const muted = rgb(0.357, 0.396, 0.451);
  const rule = rgb(0.89, 0.9, 0.918);
  const brand = rgb(0.106, 0.145, 0.482);
  const bytes = await logoPng();
  const logo: PDFImage | null = bytes ? await doc.embedPng(bytes) : null;

  const fit = (text: string, f: PDFFont, size: number, width: number) => {
    let t = ansi(text);
    if (f.widthOfTextAtSize(t, size) <= width) return t;
    while (t.length > 1 && f.widthOfTextAtSize(`${t}...`, size) > width) t = t.slice(0, -1);
    return `${t}...`;
  };

  let page = doc.addPage([W, H]);
  let y = H - M;
  const header = () => {
    if (logo) {
      const h = 34;
      const w = (logo.width / logo.height) * h;
      page.drawImage(logo, { x: M, y: H - M - h + 6, width: w, height: h });
    } else {
      page.drawText("Book Clarity", { x: M, y: H - M - 20, size: 18, font: bold, color: brand });
    }
    const t = "Commission statement";
    page.drawText(t, { x: W - M - bold.widthOfTextAtSize(t, 16), y: H - M - 16, size: 16, font: bold, color: ink });
    y = H - M - 52;
  };
  header();

  page.drawText(ansi(`${exec.name} - ${fmtMonth(month)}`), { x: M, y: y - 12, size: 13, font: bold, color: ink });
  y -= 20;
  const status =
    st?.status === "PAID"
      ? `Paid ${fmtDate(st.paidAt)}${st.paidMethod ? ` by ${st.paidMethod}` : ""}${st.paidReference ? ` (transaction ${st.paidReference})` : ""}`
      : `Not paid yet${exec.payoutMethod ? ` - to be paid by ${exec.payoutMethod}${exec.payoutDetails ? ` (${exec.payoutDetails})` : ""}` : ""}`;
  page.drawText(fit(`${status}  |  Total ${formatUsd(total)}`, font, 10, W - 2 * M), { x: M, y: y - 10, size: 10, font, color: muted });
  y -= 28;

  const cols = [
    { h: "Date", x: M, w: 70 },
    { h: "Client", x: M + 70, w: 290 },
    { h: "Type", x: M + 360, w: 100 },
    { h: "Paid month", x: M + 460, w: 70 },
    { h: "Base", x: M + 530, w: 80, right: true },
    { h: "Rate", x: M + 610, w: 40, right: true },
    { h: "Commission", x: M + 650, w: 62, right: true },
  ];
  const cell = (c: (typeof cols)[number], text: string, f: PDFFont, size = 9) => {
    const t = fit(text, f, size, c.w - 6);
    const x = c.right ? c.x + c.w - 6 - f.widthOfTextAtSize(t, size) : c.x;
    page.drawText(t, { x, y: y - size, size, font: f, color: ink });
  };
  const head = () => {
    for (const c of cols) cell(c, c.h, bold, 8);
    y -= 14;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: rule });
    y -= 4;
  };
  head();
  for (const l of lines) {
    if (y - 18 < M + 30) {
      page = doc.addPage([W, H]);
      header();
      head();
    }
    cell(cols[0], fmtDate(l.occurredAt), font);
    cell(cols[1], l.note ? `${l.clientName} - ${l.note}` : l.clientName, font);
    cell(cols[2], l.kind === "EARNED" ? "Payment" : l.kind === "ACE_PREPAID" ? "ACE months 1-6" : l.kind === "MANUAL" ? "Added by hand" : "Refund (clawback)", font);
    cell(cols[3], l.kind === "ACE_PREPAID" ? "1-6" : l.windowIndex ? `${l.windowIndex} of ${l.windowMonths}` : "-", font);
    cell(cols[4], formatUsd(l.baseCents), font);
    cell(cols[5], `${l.rateBp / 100}%`, font);
    cell(cols[6], formatUsd(l.amountCents), font);
    y -= 15;
    page.drawLine({ start: { x: M, y: y + 2 }, end: { x: W - M, y: y + 2 }, thickness: 0.3, color: rule });
  }
  if (y - 24 < M) {
    page = doc.addPage([W, H]);
    header();
  }
  y -= 6;
  page.drawLine({ start: { x: M + 460, y }, end: { x: W - M, y }, thickness: 1, color: ink });
  y -= 4;
  cell(cols[3], "Total", bold, 10);
  cell(cols[6], formatUsd(total), bold, 10);

  const pages = doc.getPages();
  pages.forEach((p, i) => {
    p.drawText(ansi(`Book Clarity, LLC  |  Generated ${new Date().toISOString().slice(0, 10)}  |  Page ${i + 1} of ${pages.length}`), { x: M, y: M - 14, size: 8, font, color: muted });
  });
  return { bytes: await doc.save(), filename: `commission-${exec.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${month}.pdf` };
}
