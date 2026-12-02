import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { bucketsBetween, change, periodOf, type Period } from "@/domain/periods";
import { formatUsd } from "@/lib/money";
import { fmtDate } from "@/lib/format";
import { liveActiveAndMrr, type LiveRow } from "@/reports/live";
import { activeAndMrr, aceContinuation, belowListPrice, commissionsReport, discountsGiven, endedClients, expectedVsCollected, newClients, revenue, withPrevious } from "@/reports/queries";

/** `help` is plain, short sentences that explain the table to someone who has never seen it. */
export type Table = { title: string; columns: string[]; rows: string[][]; help?: string[] };

/** Shown at the top of the Reports page and of every PDF. */
export const READING_GUIDE: string[] = [
  "Money is counted on the day it arrived in our account. A card payment arrives right away. A bank payment (ACH) takes about 4 to 6 days, so we count it on the day it finished, not the day the client started it. Example: a bank payment started on Oct 29 that finished on Nov 4 counts in November.",
  "Most tables have three number columns. The first is the time you picked. The second is the time before it. “Change” is the first one minus the second.",
  "“(so far)” means the time is not over yet, so the numbers can still grow.",
  "A minus sign (−) means money going out or a number going down. A dash on its own (-) means there is nothing to show.",
  "All money is in US dollars.",
];

/** One friendly line under each report's name. */
export const REPORT_ABOUT: Record<string, string> = {
  revenue: "How much money arrived, and what kind of money it was.",
  expected: "Did clients pay what we expected? The money we expected, next to the money that really arrived.",
  "new-clients": "Who joined us during this time.",
  "ended-clients": "Who left us during this time.",
  "ace-continuation": "What ACE clients decided after their first 6 months.",
  "active-mrr": "How many clients we have, and how much regular monthly money they bring in, month by month.",
  discounts: "Every way a client paid less than the normal price.",
  commissions: "How much commission was earned, and how much has been paid out.",
};

const shortDay = (d: Date, tz: string) => d.toLocaleDateString("en-US", { timeZone: tz, month: "short", day: "numeric" });

export const REPORTS = [
  { key: "revenue", title: "Revenue collected" },
  { key: "expected", title: "Expected vs collected" },
  { key: "new-clients", title: "New clients" },
  { key: "ended-clients", title: "Cancellations and ended clients" },
  { key: "ace-continuation", title: "ACE continuation" },
  { key: "active-mrr", title: "Active clients and MRR" },
  { key: "discounts", title: "Discounts given" },
  { key: "commissions", title: "Commissions" },
] as const;
export type ReportKey = (typeof REPORTS)[number]["key"] | "all";
export const isReportKey = (k: string): k is ReportKey => k === "all" || REPORTS.some((r) => r.key === k);

/** "+$50.00 (+12.5%)", "new" when there was nothing before, "—" when both are zero. */
export function fmtChange(cur: number, prev: number, money: boolean): string {
  const c = change(cur, prev);
  if (cur === 0 && prev === 0) return "—";
  if (c.pct === null) return "new";
  const sign = c.delta > 0 ? "+" : c.delta < 0 ? "−" : "";
  const abs = money ? formatUsd(Math.abs(c.delta)) : String(Math.abs(c.delta));
  return `${sign}${abs} (${c.pct > 0 ? "+" : ""}${c.pct}%)`;
}

type Line = [label: string, cur: number, prev: number, money: boolean];
/** A period that hasn't finished yet is labelled "(so far)" so a part-month never reads as a drop. */
export const periodLabel = (p: Period, now: Date) => (p.end > now ? `${p.label} (so far)` : p.label);
const compare = (title: string, cur: Period, prev: Period, lines: Line[], now: Date): Table => ({
  title,
  columns: [title.split(" (")[0], periodLabel(cur, now), periodLabel(prev, now), "Change"],
  rows: lines.map(([l, c, p, m]) => [l, m ? formatUsd(c) : String(c), m ? formatUsd(p) : String(p), fmtChange(c, p, m)]),
});

const withHelp = (t: Table, help: string[]): Table => ({ ...t, help });

async function tablesFor(key: Exclude<ReportKey, "all">, p: Period, now: Date): Promise<Table[]> {
  switch (key) {
    case "revenue": {
      const r = await withPrevious(revenue, p);
      const [a, b] = [r.current.types, r.previous.types];
      const lines: Line[] = [
        ["Monthly packages", a.packagesCents, b.packagesCents, true],
        ["Onboarding fees", a.onboardingCents, b.onboardingCents, true],
        ["ACE payments", a.aceCents, b.aceCents, true],
        ["Card fees (3%)", a.cardFeesCents, b.cardFeesCents, true],
        ["Other invoices", a.otherCents, b.otherCents, true],
        ["Sales tax", a.taxCents, b.taxCents, true],
        ["Refunds", a.refundsCents, b.refundsCents, true],
        ["Total collected", a.totalCents, b.totalCents, true],
      ];
      const names = [...new Set([...r.current.byPackage, ...r.previous.byPackage].map((x) => x.name))].sort();
      const of = (list: { name: string; cents: number }[], n: string) => list.find((x) => x.name === n)?.cents ?? 0;
      return [
        withHelp(compare("Revenue", r.period, r.previousPeriod, lines, now), [
          "This table shows all the money that arrived in our account during this time.",
          "“Monthly packages” is the regular monthly price clients pay for their package.",
          "“Onboarding fees” is the one-time start-up fee a new client pays.",
          "“ACE payments” is money from ACE for the clients it pays for.",
          "“Card fees (3%)” is the small extra charge when a client pays with a credit card.",
          "“Other invoices” is any bill that is not a monthly package. “Sales tax” is tax we collected for the government.",
          "“Refunds” is money we gave back, so it shows as a minus. “Total collected” is everything above added up.",
        ]),
        withHelp(compare("Monthly package revenue (by package)", r.period, r.previousPeriod, names.map((n) => [n, of(r.current.byPackage, n), of(r.previous.byPackage, n), true]), now), [
          "This is only the “Monthly packages” money from the table above, sorted by which package the client has.",
          "“Package not set” means we do not know yet which package that client is on.",
        ]),
      ];
    }
    case "expected": {
      const r = await withPrevious((x) => expectedVsCollected(x), p);
      const pct = (x: { expectedCents: number; collectedCents: number }) => (x.expectedCents ? Math.round((x.collectedCents / x.expectedCents) * 1000) / 10 : 0);
      const t = compare("Expected vs collected", r.period, r.previousPeriod, [
        ["Expected (monthly bills)", r.current.expectedCents, r.previous.expectedCents, true],
        ["Collected", r.current.collectedCents, r.previous.collectedCents, true],
        ["Outstanding past due (today's statuses)", r.current.outstandingPastDueCents, r.previous.outstandingPastDueCents, true],
      ], now);
      t.rows.push(["Collected %", `${pct(r.current)}%`, `${pct(r.previous)}%`, ""]);
      return [withHelp(t, [
        "“Expected” is the money we thought clients would pay for their monthly bills this time.",
        "“Collected” is the money that really arrived.",
        "“Collected %” is collected divided by expected. 100% means everyone paid what we expected.",
        "“Outstanding past due” is money still unpaid right now by clients who are late. It always uses today's list of late clients, even when you look at an older month.",
      ])];
    }
    case "new-clients": {
      const r = await withPrevious(newClients, p);
      const names = [...new Set([...r.current.byPackage, ...r.previous.byPackage].map((x) => x.name))].sort();
      const of = (list: { name: string; count: number }[], n: string) => list.find((x) => x.name === n)?.count ?? 0;
      return [
        withHelp(compare("New clients", r.period, r.previousPeriod, [
          ["Total", r.current.total, r.previous.total, false],
          ["Direct", r.current.direct, r.previous.direct, false],
          ["ACE", r.current.ace, r.previous.ace, false],
          ...names.map((n): Line => [`Package: ${n}`, of(r.current.byPackage, n), of(r.previous.byPackage, n), false]),
        ], now), [
          "These are counts of people, not dollars. “Total” is how many new clients started during this time.",
          "“Direct” clients pay us themselves. “ACE” clients have their first 6 months paid for by ACE.",
          "The “Package” lines count the new clients for each package.",
        ]),
        withHelp({ title: `New clients in ${r.period.label}`, columns: ["Client", "Type", "Package", "Started"], rows: r.current.clients.map((c) => [c.name, c.type === "ACE" ? "ACE" : "Direct", c.packageName, fmtDate(c.date)]) }, [
          "Every new client, their package, and the day they started.",
        ]),
      ];
    }
    case "ended-clients": {
      const r = await withPrevious(endedClients, p);
      return [
        withHelp(compare("Ended clients", r.period, r.previousPeriod, [
          ["Total", r.current.total, r.previous.total, false],
          ["Direct", r.current.direct, r.previous.direct, false],
          ["ACE", r.current.ace, r.previous.ace, false],
        ], now), [
          "A client has “ended” when they are no longer with us. These are counts of people, not dollars.",
          "“Direct” clients paid us themselves. “ACE” clients were paid for by ACE.",
        ]),
        withHelp({ title: `Ended in ${r.period.label}`, columns: ["Client", "Type", "Package", "Ended"], rows: r.current.clients.map((c) => [c.name, c.type === "ACE" ? "ACE" : "Direct", c.packageName, fmtDate(c.date)]) }, [
          "Every client who ended, their package, and the day they ended.",
        ]),
      ];
    }
    case "ace-continuation": {
      const r = await withPrevious(aceContinuation, p);
      const rate = (x: { ratePct: number | null }) => (x.ratePct === null ? "—" : `${x.ratePct}%`);
      const t = compare("ACE clients reaching month 6", r.period, r.previousPeriod, [
        ["Continued (pay directly)", r.current.continued, r.previous.continued, false],
        ["Ended", r.current.ended, r.previous.ended, false],
        ["Undecided", r.current.undecided, r.previous.undecided, false],
      ], now);
      t.rows.push(["Continuation rate", rate(r.current), rate(r.previous), ""]);
      return [
        withHelp(t, [
          "ACE pays for a client's first 6 months. After that, the client chooses what to do.",
          "“Continued” clients keep going and pay us themselves. “Ended” clients stop. “Undecided” clients have not chosen yet.",
          "“Continuation rate” is Continued divided by (Continued + Ended). Clients who have not decided are not counted.",
        ]),
        withHelp({ title: `ACE clients whose prepaid months ended in ${r.period.label}`, columns: ["Client", "Prepaid until", "Outcome"], rows: r.current.clients.map((c) => [c.name, fmtDate(c.prepaidUntil), c.outcome]) }, [
          "The ACE clients whose 6 prepaid months finished in this time, and what each one chose.",
        ]),
      ];
    }
    case "active-mrr": {
      const rows = await mrrTrend(p, now);
      return [withHelp({ title: "Active clients and MRR (by month)", columns: ["Month", "Active clients", "MRR"], rows: rows.map((r) => [r.label, String(r.active), formatUsd(r.mrrCents)]) }, [
        "“Active clients” is how many clients were paying us, or were paid for by ACE, in that month.",
        "“MRR” means monthly recurring revenue: the regular monthly package money those clients brought in that month.",
        "This table always shows 12 months in a row, so you can see whether we are growing.",
        "A finished month is counted by the bills sent in it.",
        "The month we are in now is live: it shows everyone who is active right now and the monthly package money they pay today, so it changes as clients join, pause or leave.",
      ])];
    }
    case "discounts": {
      const r = await withPrevious(discountsGiven, p);
      // Clients paying below list price (a lower price on the subscription, no Stripe coupon) count as discounts too.
      const [belowNow, belowBefore] = await Promise.all([belowListPrice(p), belowListPrice(r.previousPeriod)]);
      const sum = (rows: { belowCents: number }[]) => rows.reduce((n, x) => n + x.belowCents, 0);
      // One row per client and package with both months side by side, so a change can be traced to who caused it.
      const was = new Map(belowBefore.map((x) => [x.key, x]));
      const now2 = new Map(belowNow.map((x) => [x.key, x]));
      const keys = [...new Set([...belowNow.map((x) => x.key), ...belowBefore.map((x) => x.key)])];
      const rowsBy = keys
        .map((k) => {
          const n = now2.get(k);
          const o = was.get(k);
          const ref = n ?? o!;
          return {
            name: ref.name,
            packageName: ref.packageName,
            nowCents: n?.belowCents ?? 0,
            wasCents: o?.belowCents ?? 0,
            listCents: n ? n.listCents / n.bills : o!.listCents / o!.bills,
            paidCents: n ? n.paidCents / n.bills : 0,
            paidOn: n ? n.paidOn.map((d) => shortDay(d, p.tz)).join(", ") : "-",
          };
        })
        .sort((x, y) => x.name.localeCompare(y.name));
      const signed = (n: number) => (n === 0 ? "-" : `${n > 0 ? "+" : "-"}${formatUsd(Math.abs(n))}`);
      const first = rowsBy.find((x) => x.nowCents > 0);
      return [
        withHelp(compare("Discounts given", r.period, r.previousPeriod, [
          ["Stripe coupons", r.current.totalCents, r.previous.totalCents, true],
          ["Lower price than list (no coupon)", sum(belowNow), sum(belowBefore), true],
          ["Total discounts", r.current.totalCents + sum(belowNow), r.previous.totalCents + sum(belowBefore), true],
        ], now), [
          "A discount means a client pays less than the normal price.",
          "“Stripe coupons”: we gave the client a coupon in Stripe, so their bill shows a discount line.",
          "“Lower price than list”: there is no coupon, but the client's price was simply set lower than our price list.",
          "“Total discounts” is the two lines above added together. It is all the money we gave up.",
          "“List price” means the normal price on our price list for that package.",
        ]),
        withHelp({ title: `Discounts by client, ${r.period.label}`, columns: ["Client", "Discount"], rows: r.current.byClient.map((c) => [c.name, formatUsd(c.cents)]) }, [
          "These are the clients who got a coupon this time, and how much money it took off their bills.",
        ]),
        withHelp({
          title: `Lower price than list, by client (no Stripe coupon)`,
          columns: ["Client", "Package", "Paid on", "List price", `Paid, ${r.period.label}`, `Below list, ${r.period.label}`, `Below list, ${r.previousPeriod.label}`, "Change"],
          rows: [
            ...rowsBy.map((x) => [x.name, x.packageName, x.paidOn, formatUsd(x.listCents), x.nowCents ? formatUsd(x.paidCents) : "-", formatUsd(x.nowCents), formatUsd(x.wasCents), x.nowCents === x.wasCents ? "-" : signed(x.nowCents - x.wasCents)]),
            ["Total", "", "", "", "", formatUsd(sum(belowNow)), formatUsd(sum(belowBefore)), signed(sum(belowNow) - sum(belowBefore))],
          ],
        }, [
          "These clients pay less than the normal price, but there is no coupon. Their price was just set lower.",
          "“List price” is the normal price for their package.",
          "“Paid on” are the days the money reached us. If you see two days, the client paid two bills in this time.",
          "“Paid” is what the client really paid for one bill, not counting card fees, start-up fees or tax.",
          `“Below list, ${r.period.label}” is list price minus paid, added up for every bill paid in ${r.period.label}. It is how much less they paid. The next column is the same thing for ${r.previousPeriod.label}.`,
          "“Change” is this time minus last time. A dash means no change.",
          ...(first ? [`Example: ${first.name} normally pays ${formatUsd(first.listCents)}. They paid ${formatUsd(first.paidCents)}. That is ${formatUsd(first.listCents - first.paidCents)} less for each bill.`] : []),
          "A bank payment takes about 4 to 6 days, so we count it on the day it finished, not the day the client started it. That is why a client can show two bills in one month.",
        ]),
      ];
    }
    case "commissions": {
      const r = await withPrevious(commissionsReport, p);
      const money = (n: number) => formatUsd(n);
      return [
        withHelp(compare("Commissions", r.period, r.previousPeriod, [
          ["Earned", r.current.totals.earnedCents, r.previous.totals.earnedCents, true],
          ["Clawbacks", r.current.totals.clawbackCents, r.previous.totals.clawbackCents, true],
          ["Net", r.current.totals.netCents, r.previous.totals.netCents, true],
        ], now), [
          "Commission is the share of a client's payment that goes to an executive.",
          "“Earned” is commission from payments that arrived. “Clawbacks” is commission taken back when a client got a refund.",
          "“Net” is earned minus clawbacks.",
        ]),
        withHelp({
          title: `Commissions by executive, ${r.period.label}`,
          columns: ["Executive", "Earned", "Clawbacks", "Net", "Paid", "Unpaid"],
          rows: [
            ...r.current.byExecutive.map((e) => [e.name, money(e.earnedCents), money(e.clawbackCents), money(e.netCents), money(e.paidCents), money(e.unpaidCents)]),
            ...(r.current.byExecutive.length ? [["Total", ...[r.current.totals.earnedCents, r.current.totals.clawbackCents, r.current.totals.netCents, r.current.totals.paidCents, r.current.totals.unpaidCents].map(money)]] : []),
          ],
        }, [
          "One row for each executive.",
          "“Paid” is commission we have already paid out to them. “Unpaid” is commission we still owe them.",
        ]),
      ];
    }
  }
}

/** MRR is monthly by nature: the 12 months ending with the selected period (or today, if it's still running). */
export async function mrrTrend(p: Period, now: Date, liveRows: () => Promise<LiveRow[]> = defaultLiveRows) {
  const lastMonth = periodOf("month", new Date(Math.min(p.end.getTime() - 1, now.getTime())), p.tz);
  const rows = await activeAndMrr(lastMonth, 12);
  const months = bucketsBetween(lastMonth, 12);
  const out = rows.map((r, i) => ({ ...r, label: periodLabel(months[i], now), period: months[i], partial: months[i].end.getTime() > now.getTime(), live: false }));
  // The month still running shows who is active right now and today's monthly money, not "billed so far".
  const last = out[out.length - 1];
  if (last?.partial) {
    try {
      const live = await liveActiveAndMrr(await liveRows(), now);
      last.active = live.active;
      last.mrrCents = live.mrrCents;
      last.live = true;
      last.label = `${months[months.length - 1].label} (right now)`;
    } catch (e) {
      console.error("[reports] live month unavailable, showing billed so far:", (e as Error).message);
    }
  }
  return out;
}

async function defaultLiveRows(): Promise<LiveRow[]> {
  const { getLiveSnapshot } = await import("@/stripe/liveSnapshot");
  return (await getLiveSnapshot()).rows;
}

export async function buildTables(key: ReportKey, p: Period, now: Date = new Date()): Promise<Table[]> {
  if (key !== "all") return tablesFor(key, p, now);
  const all = await Promise.all(REPORTS.map((r) => tablesFor(r.key, p, now)));
  return all.flat();
}

/** RFC 4180 CSV. Cells that a spreadsheet would run as a formula get a leading apostrophe. */
export function toCsv(tables: Table[]): string {
  const cell = (v: string) => {
    // Plain amounts like "-$100.00" or "-12.5%" stay numbers; anything else a spreadsheet could run gets an apostrophe.
    const norm = v.replace(/^−/, "-");
    const numeric = /^-?\$?[\d,]+(\.\d+)?%?$/.test(norm);
    const safe = !numeric && /^[=+\-@\t\r]/.test(norm) ? `'${norm}` : norm;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const lines: string[] = [];
  tables.forEach((t, i) => {
    if (i > 0) lines.push("");
    lines.push(cell(t.title), t.columns.map(cell).join(","), ...t.rows.map((r) => r.map(cell).join(",")));
  });
  return lines.join("\r\n") + "\r\n";
}

/** The standard PDF fonts only cover Windows-1252; swap common Unicode punctuation for safe equivalents. */
export const ansi = (s: string) =>
  s.replace(/[−–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/•/g, "*").replace(/…/g, "...").replace(/[^\x20-\x7e\xa0-\xff]/g, "?");

function fit(text: string, font: PDFFont, size: number, width: number): string {
  let t = ansi(text);
  if (font.widthOfTextAtSize(t, size) <= width) return t;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}...`, size) > width) t = t.slice(0, -1);
  return `${t}...`;
}

/** A plain, printable PDF of the report tables (letter size, page breaks as needed). */
export async function toPdf(title: string, subtitle: string, tables: Table[], intro: string[] = []): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`${title} - ${subtitle}`);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const [W, H, M] = [792, 612, 40]; // landscape: report tables can be wide
  const ink = rgb(0.106, 0.122, 0.141);
  const muted = rgb(0.357, 0.396, 0.451);
  const line = rgb(0.89, 0.9, 0.918);
  let page = doc.addPage([W, H]);
  let y = H - M;
  const newPage = () => { page = doc.addPage([W, H]); y = H - M; };
  const need = (h: number) => { if (y - h < M) newPage(); };

  page.drawText(ansi(title), { x: M, y: y - 16, size: 16, font: bold, color: ink });
  y -= 22;
  page.drawText(ansi(`${subtitle} · generated ${new Date().toISOString().slice(0, 10)}`), { x: M, y: y - 10, size: 9, font, color: muted });
  y -= 26;

  const wrapText = (text: string, f: PDFFont, size: number, width: number): string[] => {
    const out: string[] = [];
    let cur = "";
    for (const w of ansi(text).split(/\s+/).filter(Boolean)) {
      const next = cur ? `${cur} ${w}` : w;
      if (f.widthOfTextAtSize(next, size) <= width) cur = next;
      else { if (cur) out.push(cur); cur = w; }
    }
    if (cur) out.push(cur);
    return out;
  };
  const bullets = (items: string[], size = 8.5) => {
    for (const it of items) {
      const lines = wrapText(it, font, size, W - 2 * M - 12);
      need(lines.length * (size + 3) + 2);
      page.drawText("-", { x: M, y: y - size, size, font, color: muted });
      lines.forEach((ln, k) => page.drawText(ln, { x: M + 12, y: y - size - k * (size + 3), size, font, color: muted }));
      y -= lines.length * (size + 3) + 2;
    }
  };
  if (intro.length) {
    page.drawText("How to read these reports", { x: M, y: y - 11, size: 11, font: bold, color: ink });
    y -= 18;
    bullets(intro);
    y -= 12;
  }

  for (const t of tables) {
    need(48);
    page.drawText(fit(t.title, bold, 11, W - 2 * M), { x: M, y: y - 11, size: 11, font: bold, color: ink });
    y -= 20;
    if (t.help?.length) { bullets(t.help); y -= 6; }
    const n = t.columns.length;
    const first = n > 1 ? Math.min(220, (W - 2 * M) * 0.4) : W - 2 * M;
    const rest = n > 1 ? (W - 2 * M - first) / (n - 1) : 0;
    const xs = t.columns.map((_, i) => (i === 0 ? M : M + first + (i - 1) * rest));
    const widths = t.columns.map((_, i) => (i === 0 ? first : rest) - 6);
    const row = (cells: string[], f: PDFFont, color = ink) => {
      need(16);
      cells.forEach((c, i) => page.drawText(fit(c, f, 9, widths[i]), { x: xs[i], y: y - 9, size: 9, font: f, color }));
      y -= 14;
      page.drawLine({ start: { x: M, y: y + 2 }, end: { x: W - M, y: y + 2 }, thickness: 0.5, color: line });
    };
    // Column headings can be long ("Below list, November 2026"), so they wrap onto up to three lines.
    const headLines = t.columns.map((c, i) => wrapText(c, bold, 8, widths[i]).slice(0, 3));
    const headH = Math.max(...headLines.map((l) => l.length), 1) * 10 + 4;
    need(headH + 16);
    headLines.forEach((ls, i) => ls.forEach((ln, k) => page.drawText(ln, { x: xs[i], y: y - 8 - k * 10, size: 8, font: bold, color: muted })));
    y -= headH;
    page.drawLine({ start: { x: M, y: y + 2 }, end: { x: W - M, y: y + 2 }, thickness: 0.5, color: line });
    if (t.rows.length === 0) row(["None in this period", ...Array(n - 1).fill("")], font, muted);
    for (const r of t.rows) row(r, font);
    y -= 14;
  }
  return doc.save();
}
