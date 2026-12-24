import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { paymentLinkRows, paymentLinksCsv } from "@/clients/paymentLinks";
import { baseUrl } from "@/notify/payments";

/** Download of every client's payment-update link. Owners and Super Admin only; each download is logged. */
export async function GET() {
  let actor;
  try {
    actor = await requirePermission("reports.view");
  } catch (e) {
    if (e instanceof ForbiddenError) return new Response("Forbidden", { status: 403 });
    throw e;
  }
  let rows;
  try {
    rows = await paymentLinkRows(baseUrl());
  } catch {
    return new Response("Links can't be created until AUTH_SECRET is set to a real value of 32 or more characters.", { status: 503 });
  }
  await writeAudit({ actorId: actor.id, action: "payment_links_exported", entity: "Client", entityId: "bulk", after: { count: rows.length } });
  return new Response(paymentLinksCsv(rows), {
    headers: { "cache-control": "no-store", "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="book-clarity-payment-links.csv"' },
  });
}
