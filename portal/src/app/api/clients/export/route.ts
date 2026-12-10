import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { clientListCsv } from "@/clients/export";

/** Download of the client list with contact details. Owners and Super Admin only (same as the reports). */
export async function GET() {
  let actor;
  try {
    actor = await requirePermission("reports.view");
  } catch (e) {
    if (e instanceof ForbiddenError) return new Response("Forbidden", { status: 403 });
    throw e;
  }
  const csv = await clientListCsv();
  await writeAudit({ actorId: actor.id, action: "client_list_exported", entity: "Client", entityId: "bulk", after: {} });
  return new Response(csv, {
    headers: { "cache-control": "no-store", "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="book-clarity-clients.csv"' },
  });
}
