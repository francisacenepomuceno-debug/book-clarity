import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage } from "pdf-lib";
import { db } from "@/lib/db";
import { requirePermission } from "@/auth/permissions";
import { statementLines } from "@/commissions/statements";
import { monthlyBreakdown } from "@/commissions/breakdown";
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

  // Grouped by package like the Monthly breakdown (with its notes: discounted, split commission, final payout…).
  type Row = { clientName: string; contactName: string | null; payout: string; finalMonth: string | null; paidCents: number | null; paidAt: Date | null; method: string | null; rateBp: number; commissionCents: number; notes: string[] };
  type Group = { packageName: string; totalCents: number; rows: Row[] };
  const brk = (await monthlyBreakdown(month)).find((e) => e.executiveId === executiveId);
  const groups: Group[] = brk
    ? brk.groups.map((g) => ({ packageName: g.packageName, totalCents: g.totalCents, rows: g.rows.filter((r) => !r.expected) })).filter((g) => g.rows.length > 0)
    : [
        {
          packageName: "All lines",
          totalCents: lines.reduce((n, l) => n + l.amountCents, 0),
          rows: lines.map((l) => ({
            clientName: l.clientName,
            contactName: null,
            payout: l.kind === "ACE_PREPAID" ? "ACE 1-6" : l.kind === "MANUAL" ? "By hand" : l.windowIndex ? `${l.windowIndex} of ${l.windowMonths}` : "-",
            finalMonth: null,
            paidCents: l.kind === "EARNED" ? l.baseCents : null,
            paidAt: l.occurredAt,
            method: null,
            rateBp: l.rateBp,
            commissionCents: l.amountCents,
            notes: [l.kind === "CLAWBACK" ? "Refund (commission taken back)" : "", l.note ?? ""].filter(Boolean),
          })),
        },
      ];

  const cols = [
    { h: "Client", x: M, w: 168 },
    { h: "Payout", x: M + 168, w: 52 },
    { h: "Final payout", x: M + 220, w: 76 },
    { h: "Client paid", x: M + 296, w: 66, right: true },
    { h: "Method", x: M + 366, w: 50 },
    { h: "Rate", x: M + 416, w: 30, right: true },
    { h: "Commission", x: M + 446, w: 62, right: true },
    { h: "Notes", x: M + 514, w: 198 },
  ];
  const text = (c: (typeof cols)[number], t: string, f: PDFFont, size: number, dy = 0, color = ink) => {
    const v = fit(t, f, size, c.w - 6);
    const x = c.right ? c.x + c.w - 6 - f.widthOfTextAtSize(v, size) : c.x;
    page.drawText(v, { x, y: y - size - dy, size, font: f, color });
  };
  const wrap = (t: string, f: PDFFont, size: number, width: number, maxLines: number): string[] => {
    const words = ansi(t).split(/\s+/).filter(Boolean);
    const out: string[] = [];
    let cur = "";
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (f.widthOfTextAtSize(next, size) <= width) cur = next;
      else { if (cur) out.push(cur); cur = w; }
    }
    if (cur) out.push(cur);
    if (out.length > maxLines) {
      const kept = out.slice(0, maxLines);
      kept[maxLines - 1] = fit(`${kept[maxLines - 1]}...`, f, size, width);
      return kept;
    }
    return out;
  };
  const head = () => {
    for (const c of cols) text(c, c.h, bold, 8);
    y -= 14;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: rule });
    y -= 4;
  };
  const newPage = () => {
    page = doc.addPage([W, H]);
    header();
    head();
  };
  head();
  const ROW = 27;
  for (const g of groups) {
    if (y - 16 - ROW < M + 24) newPage();
    page.drawRectangle({ x: M, y: y - 15, width: W - 2 * M, height: 15, color: rgb(0.945, 0.957, 0.976) });
    text(cols[0], g.packageName, bold, 9, 3);
    text(cols[6], formatUsd(g.totalCents), bold, 9, 3);
    y -= 17;
    for (const r of g.rows) {
      if (y - ROW < M + 24) newPage();
      text(cols[0], r.clientName, font, 8.5);
      if (r.contactName) text(cols[0], r.contactName, font, 7, 11, muted);
      text(cols[1], r.payout === "Added by hand" ? "By hand" : r.payout, font, 8.5);
      text(cols[2], r.finalMonth ? fmtMonth(r.finalMonth) : "-", font, 8.5);
      if (r.paidCents != null) {
        text(cols[3], formatUsd(r.paidCents), font, 8.5);
        if (r.paidAt) text(cols[3], fmtDate(r.paidAt), font, 7, 11, muted);
      } else {
        text(cols[3], "-", font, 8.5);
      }
      text(cols[4], r.method ?? "-", font, 8.5);
      text(cols[5], `${r.rateBp / 100}%`, font, 8.5);
      text(cols[6], formatUsd(r.commissionCents), font, 8.5);
      wrap(r.notes.join(" | "), font, 7.5, cols[7].w - 6, 2).forEach((ln, k) => page.drawText(ln, { x: cols[7].x, y: y - 7.5 - k * 9, size: 7.5, font, color: ink }));
      y -= ROW;
      page.drawLine({ start: { x: M, y: y + 3 }, end: { x: W - M, y: y + 3 }, thickness: 0.3, color: rule });
    }
  }
  if (y - 24 < M) newPage();
  y -= 6;
  page.drawLine({ start: { x: M + 296, y }, end: { x: W - M, y }, thickness: 1, color: ink });
  y -= 4;
  text(cols[3], "Total", bold, 10);
  text(cols[6], formatUsd(total), bold, 10);

  const pages = doc.getPages();
  pages.forEach((p, i) => {
    p.drawText(ansi(`Book Clarity, LLC  |  Generated ${new Date().toISOString().slice(0, 10)}  |  Page ${i + 1} of ${pages.length}`), { x: M, y: M - 14, size: 8, font, color: muted });
  });
  return { bytes: await doc.save(), filename: `commission-${exec.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${month}.pdf` };
}
