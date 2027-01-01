import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { ansi } from "@/reports/export";
import { formatUsd } from "@/lib/money";
import { fmtDate } from "@/lib/format";
import { GROUP_DESCRIPTIONS, dueText, isLeaving, type BiweeklyReport } from "@/reports/biweekly";

const navy = rgb(0.122, 0.137, 0.525);
const green = rgb(0.078, 0.612, 0.227);
const ink = rgb(0.106, 0.122, 0.141);
const muted = rgb(0.357, 0.396, 0.451);
const rule = rgb(0.89, 0.9, 0.918);
const band = rgb(0.955, 0.96, 0.975);
const white = rgb(1, 1, 1);
const [W, H, M] = [792, 612, 40];

async function logoPng(): Promise<Uint8Array | null> {
  try {
    return await readFile(path.join(process.cwd(), "public", "brand", "book-clarity-logo.png"));
  } catch {
    return null;
  }
}

type Col = { h: string; w: number; right?: boolean };

/** The bi-weekly account status report as a branded landscape PDF (Book Clarity logo, navy and green). */
export async function biweeklyReportPdf(r: BiweeklyReport): Promise<{ bytes: Uint8Array; filename: string }> {
  const doc = await PDFDocument.create();
  const stamp = fmtDate(r.generatedAt);
  doc.setTitle(`Bi-Weekly Account Status Report - ${stamp}`);
  doc.setAuthor("Book Clarity, LLC");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const png = await logoPng();
  const logo = png ? await doc.embedPng(png) : null;

  const fit = (text: string, f: PDFFont, size: number, width: number) => {
    let t = ansi(text);
    if (f.widthOfTextAtSize(t, size) <= width) return t;
    while (t.length > 1 && f.widthOfTextAtSize(`${t}...`, size) > width) t = t.slice(0, -1);
    return `${t}...`;
  };

  /** Breaks text into lines that fit the width, on spaces (a single word longer than the width is split). */
  const wrap = (text: string, f: PDFFont, size: number, width: number): string[] => {
    const lines: string[] = [];
    let line = "";
    for (const word of ansi(text).split(/\s+/).filter(Boolean)) {
      let w = word;
      while (f.widthOfTextAtSize(w, size) > width && w.length > 1) {
        // Split a word that is wider than the column.
        let cut = w.length - 1;
        while (cut > 1 && f.widthOfTextAtSize(w.slice(0, cut), size) > width) cut--;
        if (line) { lines.push(line); line = ""; }
        lines.push(w.slice(0, cut));
        w = w.slice(cut);
      }
      const next = line ? `${line} ${w}` : w;
      if (!line || f.widthOfTextAtSize(next, size) <= width) line = next;
      else { lines.push(line); line = w; }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [""];
  };

  let page: PDFPage = doc.addPage([W, H]);
  let y = H - M;
  const header = (first: boolean) => {
    if (logo) {
      const h = first ? 40 : 28;
      page.drawImage(logo, { x: M, y: H - M - h + 6, width: (logo.width / logo.height) * h, height: h });
    } else page.drawText("Book Clarity", { x: M, y: H - M - 20, size: 18, font: bold, color: navy });
    const t = "Bi-Weekly Account Status Report";
    page.drawText(t, { x: W - M - bold.widthOfTextAtSize(t, first ? 17 : 12), y: H - M - (first ? 14 : 10), size: first ? 17 : 12, font: bold, color: navy });
    const d = `As of ${stamp}`;
    page.drawText(d, { x: W - M - font.widthOfTextAtSize(d, 10), y: H - M - (first ? 30 : 24), size: 10, font, color: muted });
    const top = H - M - (first ? 50 : 36);
    page.drawRectangle({ x: M, y: top, width: W - 2 * M, height: 2, color: green });
    y = top - 16;
  };
  header(true);
  const room = (need: number, again?: () => void) => {
    if (y - need >= M + 14) return;
    page = doc.addPage([W, H]);
    header(false);
    again?.();
  };

  const title = (t: string, sub?: string) => {
    room(60);
    page.drawText(t, { x: M, y: y - 12, size: 13, font: bold, color: navy });
    if (sub) page.drawText(fit(sub, font, 9, W - 2 * M - 220), { x: M + 230, y: y - 11, size: 9, font, color: muted });
    y -= 22;
  };

  /** One table: a navy header row, striped rows, an optional bold total row. Repeats the header after a page break. */
  const table = (cols: Col[], rows: string[][], total?: string[]) => {
    const total_w = cols.reduce((n, c) => n + c.w, 0);
    const scale = (W - 2 * M) / total_w;
    const cs = cols.map((c) => ({ ...c, w: c.w * scale }));
    // Long text (notes, business names) wraps onto more lines inside its column instead of being cut off.
    const linesOf = (cells: string[], f: PDFFont) => cs.map((c, i) => wrap(cells[i] ?? "", f, 8, c.w - 8));
    const heightOf = (cells: string[], f: PDFFont) => Math.max(15, Math.max(...linesOf(cells, f).map((l) => l.length)) * 10 + 5);
    const draw = (cells: string[], f: PDFFont, color: typeof ink, bg?: typeof band) => {
      const lines = linesOf(cells, f);
      const h = Math.max(15, Math.max(...lines.map((l) => l.length)) * 10 + 5);
      if (bg) page.drawRectangle({ x: M, y: y - h, width: W - 2 * M, height: h, color: bg });
      let x = M;
      cs.forEach((c, i) => {
        lines[i]!.forEach((v, k) => {
          page.drawText(v, { x: c.right ? x + c.w - 4 - f.widthOfTextAtSize(v, 8) : x + 4, y: y - 11 - k * 10, size: 8, font: f, color });
        });
        x += c.w;
      });
      y -= h;
    };
    const head = () => draw(cs.map((c) => c.h), bold, white, navy);
    room(60);
    // The header row gets its colour from draw's bg; the cells are right-aligned where the column asks.
    head();
    rows.forEach((row, n) => {
      room(heightOf(row, font) + 3, head);
      draw(row, font, ink, n % 2 ? band : undefined);
    });
    if (total) {
      room(heightOf(total, bold) + 3, head);
      page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1, color: green });
      draw(total, bold, ink);
    }
    y -= 14;
  };

  const usd = (c: number) => formatUsd(c);
  const d = (x: Date | null) => (x ? fmtDate(x) : "");
  const empty = (t: string) => {
    room(24);
    page.drawText(t, { x: M, y: y - 10, size: 9, font, color: muted });
    y -= 22;
  };

  const rowCols: Col[] = [
    { h: "Client", w: 112 }, { h: "Business", w: 150 }, { h: "Plan", w: 62 }, { h: "Monthly rate", w: 64, right: true },
    { h: "Last payment", w: 74 }, { h: "Next invoice", w: 80 }, { h: "Status", w: 82 }, { h: "Notes", w: 190 },
  ];
  const asRow = (x: BiweeklyReport["active"][number]) => [x.client, x.business, x.plan, usd(x.monthlyCents), d(x.lastPaid), dueText(x) ?? d(x.nextInvoice), x.status, x.notes];

  title("Active clients", `${r.active.length} on direct billing`);
  if (r.active.length) table(rowCols, r.active.map(asRow), ["TOTAL", "", "", usd(r.totals.activeCents), "", "", "", ""]);
  else empty("No active clients.");

  title("Pending additional revenue", "Signed up, not fully started");
  if (r.pending.length)
    table(
      [{ h: "Client", w: 130 }, { h: "Business", w: 170 }, { h: "Plan", w: 70 }, { h: "Monthly rate", w: 70, right: true }, { h: "Status", w: 70 }, { h: "Notes", w: 260 }],
      r.pending.map((x) => [x.client, x.business, x.plan, usd(x.monthlyCents), x.status, x.notes]),
      ["TOTAL", "", "", usd(r.totals.pendingCents), "", ""],
    );
  else empty("Nobody is pending.");

  title("ACE clients not on direct bill yet");
  if (r.ace.length)
    table(
      [{ h: "Client", w: 130 }, { h: "Business", w: 170 }, { h: "Plan", w: 70 }, { h: "Monthly rate", w: 70, right: true }, { h: "End of 6 months", w: 90 }, { h: "Remarks", w: 240 }],
      r.ace.map((a) => [a.name, a.company ?? "", a.plan, usd(a.monthlyCents), d(a.endsAt), a.note]),
      ["TOTAL", "", "", usd(r.totals.aceCents), "", ""],
    );
  else empty("No ACE clients waiting to move to direct billing.");

  title("Potential monthly revenue");
  table(
    [{ h: "", w: 260 }, { h: "Monthly", w: 110, right: true }, { h: "Annualized", w: 110, right: true }],
    [
      ["Current active revenue", usd(r.totals.activeCents), usd(r.totals.activeCents * 12)],
      ["Pending additional revenue", usd(r.totals.pendingCents), usd(r.totals.pendingCents * 12)],
      ["ACE clients (not on direct bill yet)", usd(r.totals.aceCents), usd(r.totals.aceCents * 12)],
    ],
    ["Total potential monthly revenue", usd(r.totals.totalCents), usd(r.totals.totalCents * 12)],
  );

  room(130); // keep the heading with its table
  title("Packages", "Clients and monthly revenue, split by active, pending and ACE");
  if (r.packages.length) {
    const sumOf = (pick: (p: BiweeklyReport["packages"][number]) => { clients: number; cents: number }) => ({
      clients: r.packages.reduce((n, p) => n + pick(p).clients, 0),
      cents: r.packages.reduce((n, p) => n + pick(p).cents, 0),
    });
    const cell = (t: { clients: number; cents: number }) => `${t.clients}  |  ${usd(t.cents)}`;
    const all = (p: { clients: number; cents: number }) => cell(p);
    table(
      [{ h: "Package", w: 110 }, { h: "Active (clients | revenue)", w: 150, right: true }, { h: "Pending", w: 130, right: true }, { h: "ACE", w: 130, right: true }, { h: "All three", w: 150, right: true }],
      r.packages.map((p) => [p.name, cell(p.active), cell(p.pending), cell(p.ace), all(p)]),
      ["TOTAL", cell(sumOf((p) => p.active)), cell(sumOf((p) => p.pending)), cell(sumOf((p) => p.ace)), cell(sumOf((p) => p))],
    );
    for (const g of GROUP_DESCRIPTIONS) {
      room(14);
      page.drawText(g.label + ": ", { x: M, y: y - 8, size: 8, font: bold, color: ink });
      page.drawText(fit(g.text, font, 8, W - 2 * M - bold.widthOfTextAtSize(g.label + ": ", 8)), { x: M + bold.widthOfTextAtSize(g.label + ": ", 8), y: y - 8, size: 8, font, color: muted });
      y -= 12;
    }
    y -= 10;
  } else empty("No packages to show.");

  title("Cancelled or not continuing", `${r.monthLabel}: direct clients who cancelled or are set to end, and ACE clients who chose not to continue`);
  if (r.cancelled.length)
    table(
      [{ h: "Client", w: 100 }, { h: "Business", w: 115 }, { h: "Plan", w: 52 }, { h: "Monthly rate", w: 60, right: true }, { h: "Type", w: 88 }, { h: "Requested", w: 62 }, { h: "Ends / ended", w: 66 }, { h: "Notes", w: 235 }],
      r.cancelled.map((c) => [c.client, c.business, c.plan, usd(c.monthlyCents), c.kind, c.requestedAt ? fmtDate(c.requestedAt) : "Not recorded", d(c.date), [c.reason, c.offboarding ? `Offboarding: ${c.offboarding}` : ""].filter(Boolean).join(" | ")]),
      ["TOTAL LEAVING (MONTHLY)", "", "", usd(r.cancelled.filter(isLeaving).reduce((n, c) => n + c.monthlyCents, 0)), "", "", "", ""],
    );
  else empty("Nobody cancelled or chose not to continue.");

  if (r.paused.length) {
    title("Paused or suspended", "Not counted in the totals above");
    table(rowCols, r.paused.map(asRow));
  }

  // The next month's forecast starts on its own page.
  const f = r.forecast;
  page = doc.addPage([W, H]);
  header(false);
  title(`${f.monthLabel} forecast`, "Package rates only, before any card fees. An estimate, not a promise.");
  table(
    [{ h: "", w: 330 }, { h: "Monthly", w: 110, right: true }],
    [
      ["Expected: active clients billing as usual, and ACE clients who said they will continue", usd(f.confirmedCents)],
      ["Possible: pending clients starting, past-due or at-risk clients paying, ACE clients not yet decided", usd(f.possibleCents)],
      ["Not billing: ending, cancelled or not continuing (" + f.lostCount + ")", usd(f.lostCents)],
    ],
    ["Expected revenue (best case with the possible)", `${usd(f.confirmedCents)} (${usd(f.bestCaseCents)})`],
  );
  const dir = f.changeCents >= 0 ? "up" : "down";
  empty(`Expected is ${dir} ${usd(Math.abs(f.changeCents))} from this month's active revenue of ${usd(r.totals.activeCents)}. Paused clients are left out.`);
  const weekly = (fc: BiweeklyReport["forecast"], note: string) => {
    title(`Week by week: ${fc.monthLabel}`, note);
    const rows = fc.weeks.map((w) => [`${w.label}${w.past ? " (past)" : ""}`, String(w.clients), usd(w.expectedCents), usd(w.possibleCents), usd(w.bestCents)]);
    if (fc.undated.clients) rows.push(["Not dated yet (pending clients)", String(fc.undated.clients), usd(0), usd(fc.undated.cents), usd(fc.undated.cents)]);
    table(
      [{ h: "Week (Monday to Sunday)", w: 200 }, { h: "Clients billing", w: 90, right: true }, { h: "Expected", w: 110, right: true }, { h: "Possible", w: 110, right: true }, { h: "Best case", w: 110, right: true }],
      rows,
      ["TOTAL", String(fc.rows.length), usd(fc.confirmedCents), usd(fc.possibleCents), usd(fc.bestCaseCents)],
    );
  };
  weekly(r.forecastThisMonth, "Each client is counted on the usual day of the month they are billed");
  weekly(f, "Expected plus possible is the best case");
  const detail = (fc: BiweeklyReport["forecast"]) => {
    title(`Weekly clients: ${fc.monthLabel}`, "Clients and payments, on each client's usual bill day");
    const groups = [...fc.weeks.map((w) => ({ label: w.label + (w.past ? " (past)" : ""), items: w.items, cents: w.bestCents })), { label: "Not dated yet", items: fc.undated.items, cents: fc.undated.cents }];
    for (const g of groups) {
      if (!g.items.length) continue;
      room(60 + g.items.length * 16);
      table(
        [{ h: `${g.label}: client`, w: 150 }, { h: "Business", w: 160 }, { h: "Plan", w: 66 }, { h: "Payment", w: 76, right: true }, { h: "Bill date", w: 76 }, { h: "Basis", w: 120 }],
        g.items.map((x) => [x.client, x.business, x.plan, usd(x.monthlyCents), x.billDate ? fmtDate(x.billDate) : "To be set", x.priceNote ? `${x.basis} (price change: ${x.priceNote})` : x.basis]),
        ["Week total", "", "", usd(g.cents), "", ""],
      );
    }
  };
  detail(r.forecastThisMonth);
  detail(f);
  title(`Who is expected to bill in ${f.monthLabel}`);
  if (f.rows.length)
    table(
      [{ h: "Client", w: 130 }, { h: "Business", w: 160 }, { h: "Plan", w: 66 }, { h: "Monthly rate", w: 76, right: true }, { h: "Bill date", w: 76 }, { h: "Basis", w: 170 }],
      f.rows.map((x) => [x.client, x.business, x.plan, usd(x.monthlyCents), x.billDate ? fmtDate(x.billDate) : "To be set", x.priceNote ? `${x.basis} (price change: ${x.priceNote})` : x.basis]),
      ["TOTAL (best case)", "", "", usd(f.bestCaseCents), "", ""],
    );
  else empty("Nothing is expected to bill.");

  const pages = doc.getPages();
  pages.forEach((p, i) => {
    const t = `Book Clarity, LLC  |  Confidential  |  Page ${i + 1} of ${pages.length}`;
    p.drawText(t, { x: W / 2 - font.widthOfTextAtSize(t, 8) / 2, y: 22, size: 8, font, color: muted });
  });
  return { bytes: await doc.save(), filename: `book-clarity-biweekly-report-${r.generatedAt.toISOString().slice(0, 10)}.pdf` };
}
