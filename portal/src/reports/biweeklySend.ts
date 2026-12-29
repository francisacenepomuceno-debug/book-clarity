import { requirePermission } from "@/auth/permissions";
import { loadBiweekly } from "@/reports/biweekly";
import { sendNotice } from "@/notify/send";
import { templates } from "@/notify/templates";
import { formatUsd } from "@/lib/money";
import { fmtDate } from "@/lib/format";
import { writeAudit } from "@/audit/log";

/** Where the bi-weekly report goes. */
export const REPORT_TO = "info@book-clarity.com";

/**
 * Emails the report summary to the company inbox, with a link to the PDF (staff open it signed in, so no client
 * numbers travel by email). A new key each press, so it can be sent again whenever it is wanted.
 */
export async function sendBiweeklyReport(): Promise<{ ok: true; to: string } | { ok: false; error: string }> {
  const viewer = await requirePermission("reports.view");
  const r = await loadBiweekly();
  const base = (process.env.PORTAL_BASE_URL ?? "").replace(/\/+$/, "");
  if (!base) return { ok: false, error: "The portal's web address (PORTAL_BASE_URL) is not set, so the email link would not work." };
  const t = templates.biweeklyReport({
    forecastLabel: r.forecast.monthLabel,
    forecast: formatUsd(r.forecast.confirmedCents),
    cancelled: r.cancelled.length,
    date: fmtDate(r.generatedAt),
    activeCount: r.active.length,
    active: formatUsd(r.totals.activeCents),
    pending: formatUsd(r.totals.pendingCents),
    ace: formatUsd(r.totals.aceCents),
    total: formatUsd(r.totals.totalCents),
    annual: formatUsd(r.totals.totalCents * 12),
    url: `${base}/reports/biweekly/pdf`,
  });
  const result = await sendNotice({
    key: `biweekly-report:${r.generatedAt.toISOString()}:${viewer.id}`,
    kind: "biweekly_report",
    to: { name: "Book Clarity", email: REPORT_TO },
    email: { subject: t.subject, html: t.html },
    staff: true,
  });
  await writeAudit({ actorId: viewer.id, action: "biweekly_report_sent", entity: "Report", entityId: "biweekly", after: { to: REPORT_TO, result } });
  if (result !== "SENT") return { ok: false, error: result === "SKIPPED" ? "Nothing was sent (a preview site, or email through GHL is not set up)." : "The email could not be sent. Try again in a minute." };
  return { ok: true, to: REPORT_TO };
}
