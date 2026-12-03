import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { bucketsBetween, change, periodOf, previous, type Period } from "@/domain/periods";
import { formatUsd } from "@/lib/money";
import { fmtDate } from "@/lib/format";
import { messageKindLabel } from "@/notify/log";
import { liveActiveAndMrr, type LiveRow } from "@/reports/live";
import { accounting, clientCounts, cohorts, commissionLiability, funnel, lifetime, mrrBridge, noticeDelivery, onboardingFees, pauses, receivables, FUNNEL_STEPS } from "@/reports/more";
import { AGING_BUCKETS, fmtPct } from "@/domain/finance";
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
  receivables: "Who owes us money right now, and how late it is.",
  retention: "How many clients we keep and lose.",
  "mrr-movement": "Why monthly recurring revenue went up or down, one reason at a time.",
  lifetime: "How long clients stay and how much each one is worth over time.",
  pauses: "Who is paused, for how long, and how much monthly money is on hold.",
  "onboarding-fees": "Start-up fees collected, waived and still owed.",
  "commission-liability": "Commission we owe now and what we expect to owe in the next 12 months.",
  notices: "Which emails and texts went out, and which did not.",
  funnel: "Of the clients we start onboarding, how many get to each step, and where they stop.",
  "month-end": "Everything the bookkeeper needs to close the month.",
  "year-end": "Everything the bookkeeper and tax preparer need for the year.",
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
  { key: "receivables", title: "Money owed to us (aging)" },
  { key: "retention", title: "Churn and retention" },
  { key: "mrr-movement", title: "MRR movement (the bridge)" },
  { key: "lifetime", title: "Client lifetime value and tenure" },
  { key: "pauses", title: "Paused clients" },
  { key: "funnel", title: "Onboarding funnel" },
  { key: "onboarding-fees", title: "Onboarding fees" },
  { key: "commission-liability", title: "Commission owed and forecast" },
  { key: "notices", title: "Notice delivery" },
] as const;
/** Accounting packs: one period each, not part of "Everything". */
export const ACCOUNTING = [
  { key: "month-end", title: "Month-end summary" },
  { key: "year-end", title: "Year-end summary" },
] as const;
export type ReportKey = (typeof REPORTS)[number]["key"] | (typeof ACCOUNTING)[number]["key"] | "all";
export const isReportKey = (k: string): k is ReportKey => k === "all" || REPORTS.some((r) => r.key === k) || ACCOUNTING.some((r) => r.key === k);
export const reportTitle = (k: string) => [...REPORTS, ...ACCOUNTING].find((r) => r.key === k)?.title ?? "Reports";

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
    case "receivables": {
      const r = await receivables(now);
      const agoLabel = (n: number) => (n <= 0 ? "not yet due" : `${n} day${n === 1 ? "" : "s"} late`);
      return [
        withHelp({
          title: "Money owed to us, by how late it is (as of today)",
          columns: ["How late", "Bills", "Owed"],
          rows: [...r.buckets.map((b) => [b.label, String(b.count), formatUsd(b.cents)]), ["Total owed", String(r.lines.length), formatUsd(r.totalCents)]],
        }, [
          "This shows unpaid bills as of today. It does not change with the time you picked, because we do not keep a history of who owed what.",
          "“Late” is counted from the due date. A bill with no due date is counted late 3 days after it was sent.",
          `Bank payments that are still clearing (${formatUsd(r.clearingCents)}) are left out. They are already on their way.`,
        ]),
        withHelp({
          title: "Unpaid bills, most late first",
          columns: ["Client", "What", "Owed", "Sent", "Due", "How late", "Note"],
          rows: r.lines.map((l) => [l.client, l.what, formatUsd(l.owedCents), fmtDate(l.billedAt), fmtDate(l.dueAt), agoLabel(l.daysLate), [l.ended ? "client has left" : "", l.paysOutside ? "pays outside Stripe" : ""].filter(Boolean).join(", ") || "-"]),
        }, ["One row for each unpaid bill. “Pays outside Stripe” means we must mark it paid by hand when the money arrives."]),
      ];
    }
    case "retention": {
      const [cur, prev, co] = await Promise.all([clientCounts(p, now), clientCounts(previous(p), now), cohorts(p, now)]);
      const counts = compare("Clients", p, previous(p), [
        ["Clients at the start", cur.opening, prev.opening, false],
        ["New clients", cur.started, prev.started, false],
        ["Clients who left", cur.ended, prev.ended, false],
        ["Clients at the end", cur.closing, prev.closing, false],
      ], now);
      counts.rows.push(["Churn rate (left ÷ at the start)", fmtPct(cur.churnPct), fmtPct(prev.churnPct), ""]);
      return [
        withHelp(counts, [
          "“Clients at the start” and “at the end” are the clients we had on the first and last moment of this time.",
          "“Churn rate” is the clients who left divided by the clients we had at the start. Lower is better.",
        ]),
        withHelp({ title: "Keeping clients, by the month they started", columns: ["Started in", "Clients", "Still with us", "Kept"], rows: co.map((c) => [c.label, String(c.started), String(c.stillHere), fmtPct(c.retentionPct)]) }, [
          "For each of the last 12 months: how many clients started, and how many of them are still with us today.",
          "Older months have had more time to lose clients, so compare months that are close in age.",
        ]),
      ];
    }
    case "mrr-movement": {
      const bridge = await mrrBridge(p, now);
      const m = bridge.moves;
      const money = (n: number) => formatUsd(n);
      const signed = (n: number) => (n < 0 ? `−${formatUsd(-n)}` : formatUsd(n));
      const bridgeRows: string[][] = [
        [`Monthly money in ${bridge.openingLabel}`, "", money(bridge.openingCents)],
        ["New or returning clients", String(m.new.count), signed(m.new.cents)],
        ["Clients who pay more", String(m.expansion.count), signed(m.expansion.cents)],
        ["Clients who pay less", String(m.contraction.count), signed(m.contraction.cents)],
        ["Clients who left", String(m.cancelled.count), signed(m.cancelled.cents)],
        ["Clients on pause", String(m.paused.count), signed(m.paused.cents)],
        ["Not billed yet or skipped a month", String(m.unbilled.count), signed(m.unbilled.cents)],
        [`Monthly money in ${bridge.closingLabel}${bridge.closingPartial ? " (so far)" : ""}`, "", money(bridge.closingCents)],
      ];
      return [
        withHelp({ title: "Why monthly money (MRR) moved", columns: ["What happened", "Clients", "Amount"], rows: bridgeRows }, [
          "This explains the change in monthly recurring revenue, one kind of change per line, so the lines add up to the end number.",
          "For a week or a month it compares the month before with the month of the period. For a year it compares last December with the last month of the year.",
          "“Not billed yet or skipped a month” is a client who was billed last month but has no bill yet this month, and has not left or paused. Usually it is timing, so look at it before calling it a loss.",
          "Monthly money here is the package money on bills sent in that month, after discounts.",
        ]),
        withHelp({ title: "What changed, client by client", columns: ["Client", "What happened", "Before", "After"], rows: bridge.clients.map((c) => [c.name, ({ new: "New or returning", expansion: "Pays more", contraction: "Pays less", cancelled: "Left", paused: "Paused", unbilled: "Not billed yet or skipped", flat: "" } as Record<string, string>)[c.move], money(c.fromCents), money(c.toCents)]) }, ["Biggest changes first."])
      ];
    }
    case "lifetime": {
      const r = await lifetime(now);
      const mo = (n: number | null) => (n === null ? "-" : (Math.round(n * 10) / 10).toString());
      const usd = (n: number | null) => (n === null ? "-" : formatUsd(Math.round(n)));
      const row = (l: string, x: Awaited<ReturnType<typeof lifetime>>["all"]) => [l, String(x.clients), String(x.active), mo(x.avgTenure), mo(x.avgTenureLeft), usd(x.avgPaidCents), usd(x.perMonthCents)];
      return [
        withHelp({
          title: "Tenure and lifetime value, by client type and package",
          columns: ["Group", "Clients", "Still with us", "Average months with us", "Average months (clients who left)", "Average paid per client", "Average paid per month"],
          rows: [...r.groups.map((g) => row(g.group, g)), row("Total, all clients", r.all)],
        }, [
          "This looks at every client from the day they started until today (or the day they left). It does not change with the time you picked.",
          "“Average paid per client” is everything a client has paid us so far, after refunds and without sales tax. It is a good guide to what a client is worth.",
          "“Average paid per month” is total paid divided by total months. Multiply it by how long you expect a client to stay to estimate lifetime value.",
          "ACE prepaid money is paid by ACE in batches, not by each client, so ACE clients only show what they paid themselves.",
        ]),
        withHelp({ title: "Top clients by money paid", columns: ["Client", "Group", "Months with us", "Paid so far", "Status"], rows: r.top.map((c) => [c.name, c.group, mo(c.months), formatUsd(c.paidCents), c.active ? "Active" : "Left"]) }, ["The 15 clients who have paid us the most."]),
      ];
    }
    case "pauses": {
      const r = await pauses(p, now);
      return [
        withHelp({
          title: "Paused clients right now",
          columns: ["Client", "Paused since", "Days paused", "Monthly money on hold", "Reason"],
          rows: [...r.lines.map((l) => [l.name, fmtDate(l.since), String(l.days), formatUsd(l.mrrCents), l.note || "-"]), ...(r.lines.length ? [["Total", "", r.avgDays === null ? "" : `${r.avgDays} on average`, formatUsd(r.mrrOnHoldCents), ""]] : [])],
        }, [
          "A paused client is not billed and earns no commission until an Owner resumes them.",
          "“Monthly money on hold” is what their latest bill was, or the package price if they have no bill yet.",
          "This list is as of today.",
        ]),
        {
          title: `Pauses and resumes in ${p.label}`,
          columns: ["Line", "Number"],
          rows: [["Clients paused", String(r.pausedInPeriod)], ["Clients resumed", String(r.resumedInPeriod)]],
          help: ["Counted from the activity log on the day the pause or resume happened."],
        },
      ];
    }
    case "onboarding-fees": {
      const [cur, prev] = [await onboardingFees(p, now), await onboardingFees(previous(p), now)];
      return [
        withHelp(compare("Onboarding fees", p, previous(p), [
          ["Fees collected", cur.collectedCents, prev.collectedCents, true],
          ["Clients who paid the fee", cur.collectedCount, prev.collectedCount, false],
          ["Fees waived (list price)", cur.waivedCents, prev.waivedCents, true],
          ["Clients with the fee waived", cur.waivedCount, prev.waivedCount, false],
        ], now), [
          "“Fees collected” is start-up fee money that arrived in this time.",
          "“Waived” counts Direct clients who started in this time with no fee. The amount is the package's normal fee, so it shows what we gave up.",
        ]),
        withHelp({ title: "Fees still owed (as of today)", columns: ["Client", "Fee", "Started", "Days since start", "Where it is"], rows: [...cur.outstanding.map((o) => [o.client, formatUsd(o.cents), fmtDate(o.startedAt), String(o.days), o.state]), ...(cur.outstanding.length ? [["Total", formatUsd(cur.outstanding.reduce((n, o) => n + o.cents, 0)), "", "", ""]] : [])] }, [
          "Direct clients whose fee has not been paid yet, longest wait first. “Payment clearing” means a bank payment is on its way.",
        ]),
        withHelp({ title: `Fees collected in ${p.label}`, columns: ["Client", "Paid on", "Fee"], rows: cur.collected.map((c) => [c.client, fmtDate(c.paidAt), formatUsd(c.cents)]) }, ["Each start-up fee that arrived in this time, and the day it arrived."]),
        withHelp({ title: `Fees waived for clients who started in ${p.label}`, columns: ["Client", "Started", "Normal fee"], rows: cur.waived.map((w) => [w.client, fmtDate(w.startedAt), w.listCents === null ? "-" : formatUsd(w.listCents)]) }, ["Direct clients who started in this time with no start-up fee, and what the fee normally is."]),
      ];
    }
    case "commission-liability": {
      const r = await commissionLiability(p, now);
      return [
        withHelp({
          title: "Commission we owe right now",
          columns: ["Executive", "Owed", "Oldest unpaid month"],
          rows: [...r.owedRows.map((o) => [o.name, formatUsd(o.cents), o.oldest]), ...(r.owedRows.length ? [["Total owed", formatUsd(r.owedCents), ""]] : [])],
        }, [
          "This is commission that was earned but is on a statement we have not marked paid. It is as of today.",
          "A minus number means clawbacks are larger than earnings for that executive.",
        ]),
        withHelp({
          title: "Commission we expect to owe in the next 12 months",
          columns: ["Month", "Expected commission", "Already earned this month"],
          rows: [...r.forecast.map((f) => [f.month, formatUsd(f.cents), f.earnedSoFarCents ? formatUsd(f.earnedSoFarCents) : "-"]), ["Total", formatUsd(r.forecastCents), ""]],
        }, [
          "This follows each client who still has paid months left in the commission window, at the amount of their latest bill.",
          "It assumes every active client keeps paying and nobody new joins, so it will go down over time. New clients and price changes are not in it.",
          "Paused clients and clients who have left are not counted.",
        ]),
      ];
    }
    case "notices": {
      const [cur, prev] = [await noticeDelivery(p), await noticeDelivery(previous(p))];
      const label = (k: string) => messageKindLabel(k);
      const t = compare("Notices", p, previous(p), [
        ["Sent", cur.totals.sent, prev.totals.sent, false],
        ["Not sent (skipped)", cur.totals.skipped, prev.totals.skipped, false],
        ["Failed", cur.totals.failed, prev.totals.failed, false],
      ], now);
      return [
        withHelp(t, [
          "A notice is an email or text the portal sends for you, like an onboarding link or a payment reminder.",
          "“Not sent (skipped)” means the portal chose not to send it, for example because Client notices were switched off or the client has no email.",
          "“Failed” means we tried and the message provider refused it.",
        ]),
        withHelp({ title: "By type of notice", columns: ["Notice", "Sent", "Skipped", "Failed"], rows: cur.byKind.map((k) => [label(k.kind), String(k.sent), String(k.skipped), String(k.failed)]) }, ["How many of each kind of notice went out, were skipped or failed in this time."]),
        withHelp({ title: "Notices that did not go out", columns: ["Date", "Notice", "Client", "Status", "To", "Why"], rows: cur.problems.map((n) => [fmtDate(n.at), label(n.kind), n.client, n.status === "FAILED" ? "Failed" : "Skipped", n.to || "-", n.why || "-"]) }, ["Each one needs a look. A client who never got their link will not move forward."]),
        withHelp({ title: "Clients who started onboarding but never got their link", columns: ["Client", "Started", "Email"], rows: cur.noInvite.map((o) => [o.client, fmtDate(o.startedAt), o.email || "-"]) }, ["Clients started in this time with no sent onboarding invite. Use “Resend link” on the Onboarding page."]),
      ];
    }
    case "funnel": {
      const [f, g] = await Promise.all([funnel(p), funnel(previous(p))]);
      const stageName: Record<string, string> = { details: "Details", agreement: "Agreement", questionnaire: "Questionnaire", payment: "Payment", call: "Booking the call" };
      return [
        withHelp({
          title: `Onboarding funnel for clients started in ${p.label}`,
          columns: ["Step", "Clients", "Share of started", `Share in ${previous(p).label}`, "Average days from start"],
          rows: f.steps.map((s, i) => [s.label, String(s.count), fmtPct(s.pct), fmtPct(g.steps[i].pct), s.avgDays === null ? "-" : String(s.avgDays)]),
        }, [
          "This follows the clients we started onboarding during this time, and shows how many reached each step.",
          "“Share of started” is clients at that step divided by clients started. The fee step only counts Direct clients, because ACE pays for its clients.",
          "“Average days from start” is how long it took, on average, from the link being sent to reaching that step.",
          "A step that is empty because the client is still working through it is not a loss yet. Look at the table below to see where clients are stopped right now.",
        ]),
        withHelp({
          title: "Where unfinished clients are stopped right now",
          columns: ["Step", "Clients"],
          rows: Object.keys(stageName).map((k) => [stageName[k], String(f.stopped.get(k) ?? 0)]),
        }, ["Only clients started in this time who have not finished. See the Onboarding page for who they are and how long they have waited."]),
      ];
    }
    case "month-end":
    case "year-end": {
      const per = key === "month-end" ? (p.kind === "month" ? p : periodOf("month", p.start, p.tz)) : p.kind === "year" ? p : periodOf("year", p.start, p.tz);
      const [a, cc, recv, comm, bridge, disc] = await Promise.all([accounting(per), clientCounts(per, now), receivables(now), commissionsReport(per), mrrBridge(per, now), discountsGiven(per)]);
      const t = a.rev.types;
      const label = periodLabel(per, now);
      const tables: Table[] = [];
      tables.push(withHelp({
        title: `${key === "month-end" ? "Month-end" : "Year-end"} summary, ${label}`,
        columns: ["Line", "Amount"],
        rows: [
          ["Monthly packages", formatUsd(t.packagesCents)],
          ["Onboarding fees", formatUsd(t.onboardingCents)],
          ["ACE payments", formatUsd(t.aceCents)],
          ["Other invoices", formatUsd(t.otherCents)],
          ["Card fees collected (3%)", formatUsd(t.cardFeesCents)],
          ["Sales tax collected", formatUsd(t.taxCents)],
          ["Refunds", formatUsd(t.refundsCents)],
          ["Total received", formatUsd(t.totalCents)],
          ["Revenue before tax (total less sales tax)", formatUsd(t.totalCents - t.taxCents)],
          ["Stripe processing fees", formatUsd(-a.stripeFees.cents)],
          ["Revenue after tax and Stripe fees", formatUsd(t.totalCents - t.taxCents - a.stripeFees.cents)],
          ["Commission earned (net of clawbacks)", formatUsd(comm.totals.netCents)],
          ["Discounts given", formatUsd(disc.totalCents)],
        ],
      }, [
        "All money is counted on the day it arrived in our account.",
        "“Sales tax collected” belongs to the government, so it is not our revenue. “Revenue before tax” takes it out.",
        "“Card fees collected” is the 3% surcharge clients pay for using a card. It is money we received.",
        "“Stripe processing fees” is what Stripe charged us to take these payments. It is a cost, so it shows as a minus. It is read from Stripe for each payment.",
        ...(a.stripeFees.missing > 0 ? [`${a.stripeFees.missing} payment${a.stripeFees.missing === 1 ? "" : "s"} in this time ${a.stripeFees.missing === 1 ? "has" : "have"} no fee yet (a bank payment can take a few days to settle). The portal fills them in each day, so the number can still grow. Payments made outside Stripe have no Stripe fee.`] : []),
        "Stripe does not give fees back on refunds, so fees on refunded payments stay in the number. To reconcile with the bank, compare “Total received” less “Stripe processing fees” with Stripe's payouts for the same dates.",
      ]));
      tables.push(withHelp({
        title: "Money received, by how it was paid",
        columns: ["Payment method", "Amount"],
        rows: [...a.methods.map((m) => [m.name, formatUsd(m.cents)]), ["Total received", formatUsd(a.methods.reduce((n, m) => n + m.cents, 0))]],
      }, ["Refunds are already taken out of each line."]));
      tables.push(withHelp({
        title: "Stripe processing fees, by how it was paid",
        columns: ["Payment method", "Stripe fee"],
        rows: [...a.stripeFees.byMethod.map((m) => [m.name, formatUsd(m.cents)]), ["Total Stripe fees", formatUsd(a.stripeFees.cents)]],
      }, ["What Stripe charged us, grouped the same way as the money received. Cards usually cost more than bank transfers."]));
      tables.push(withHelp({
        title: "Bills sent in this time",
        columns: ["Line", "Amount"],
        rows: [["Bills sent", String(a.billed.count)], ["Before discounts", formatUsd(a.billed.subtotalCents)], ["Discounts", formatUsd(a.billed.discountCents)], ["Billed in total", formatUsd(a.billed.totalCents)], ["Still unpaid today (all time)", formatUsd(recv.totalCents)]],
      }, ["“Still unpaid today” is every unpaid bill as of today, not only the ones sent in this time. See the aging report for who owes it."]));
      tables.push(withHelp({
        title: "Sales tax collected, by client's state",
        columns: ["State", "Tax collected"],
        rows: [...a.taxByState.map((x) => [x.name, formatUsd(x.cents)]), ...(a.taxByState.length ? [["Total", formatUsd(a.taxByState.reduce((n, x) => n + x.cents, 0))]] : [])],
      }, ["This is what to report and pay as sales tax, grouped by the state on the client's record."]));
      if (key === "year-end") {
        const uniq = bucketsBetween(periodOf("month", new Date(per.end.getTime() - 1), per.tz), 12);
        const rv = await Promise.all(uniq.map((m) => revenue(m)));
        const row = (l: string, x: { packagesCents: number; onboardingCents: number; aceCents: number; otherCents: number; cardFeesCents: number; taxCents: number; refundsCents: number; totalCents: number }) =>
          [l, ...[x.packagesCents, x.onboardingCents, x.aceCents, x.otherCents, x.cardFeesCents, x.taxCents, x.refundsCents, x.totalCents].map(formatUsd)];
        tables.push(withHelp({
          title: `Month by month, ${per.label}`,
          columns: ["Month", "Packages", "Onboarding", "ACE", "Other", "Card fees", "Sales tax", "Refunds", "Total"],
          rows: [...rv.map((x, i) => row(uniq[i].label, x.types)), row("Whole year", t)],
        }, ["The same lines as the summary above, for each month. The last row is the whole year."]));
        tables.push(withHelp({ title: "Monthly package money, by package", columns: ["Package", "Amount"], rows: a.rev.byPackage.map((x) => [x.name, formatUsd(x.cents)]) }, ["Package money after refunds, by the package each client is on."]));
        tables.push(withHelp({ title: "Money received, by client", columns: ["Client", "Received"], rows: a.byClient.map((x) => [x.name, formatUsd(x.cents)]) }, ["Everything each client paid us in the year, after refunds. Biggest first."]));
        tables.push(withHelp({
          title: `Commissions by executive, ${per.label}`,
          columns: ["Executive", "Earned", "Clawbacks", "Net", "Paid", "Unpaid"],
          rows: comm.byExecutive.map((e) => [e.name, formatUsd(e.earnedCents), formatUsd(e.clawbackCents), formatUsd(e.netCents), formatUsd(e.paidCents), formatUsd(e.unpaidCents)]),
        }, ["“Unpaid” is commission still owed at the time you run this report."]));
        tables.push(withHelp({
          title: "Clients and monthly money over the year",
          columns: ["Line", "Number"],
          rows: [["Clients on Jan 1", String(cc.opening)], ["New clients", String(cc.started)], ["Clients who left", String(cc.ended)], ["Clients at the end", String(cc.closing)], [`Monthly money in ${bridge.openingLabel}`, formatUsd(bridge.openingCents)], [`Monthly money in ${bridge.closingLabel}${bridge.closingPartial ? " (so far)" : ""}`, formatUsd(bridge.closingCents)]],
        }, ["How big we were at the start and at the end of the year."]));
      } else {
        tables.push(withHelp({
          title: "Clients this month",
          columns: ["Line", "Clients"],
          rows: [["At the start", String(cc.opening)], ["New", String(cc.started)], ["Left", String(cc.ended)], ["At the end", String(cc.closing)]],
        }, ["A quick count so the month closes with the client numbers."]));
        tables.push(withHelp({
          title: "Commission earned",
          columns: ["Executive", "Earned", "Clawbacks", "Net", "Paid", "Unpaid"],
          rows: comm.byExecutive.map((e) => [e.name, formatUsd(e.earnedCents), formatUsd(e.clawbackCents), formatUsd(e.netCents), formatUsd(e.paidCents), formatUsd(e.unpaidCents)]),
        }, ["Commission is an expense of the month it was earned."]));
      }
      tables.push(withHelp({
        title: "Every payment received",
        columns: ["Date", "Client", "What", "How paid", "Before discount", "Discount", "Card fee", "Tax", "Refunded", "Received", "Stripe fee"],
        rows: a.ledger.map((l) => [fmtDate(l.paidAt), l.client, l.what, l.method, formatUsd(l.billedCents), formatUsd(l.discountCents), formatUsd(l.cardFeeCents), formatUsd(l.taxCents), formatUsd(l.refundedCents), formatUsd(l.receivedCents), l.stripeFeeCents === null ? "not read yet" : formatUsd(l.stripeFeeCents)]),
      }, ["One row for each payment, in date order, so the bookkeeper can match each one to the bank. “Received” is after refunds. “Stripe fee” is what Stripe charged us for that payment."]));
      return tables;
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
