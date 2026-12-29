import { ForbiddenError } from "@/auth/permissions";
import { loadBiweekly } from "@/reports/biweekly";
import { biweeklyReportPdf } from "@/reports/biweeklyPdf";

/** Staff with Reports access: the bi-weekly account status report as a PDF. */
export async function GET() {
  try {
    const pdf = await biweeklyReportPdf(await loadBiweekly());
    return new Response(Buffer.from(pdf.bytes), {
      headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${pdf.filename}"`, "cache-control": "private, no-store" },
    });
  } catch (e) {
    if (e instanceof ForbiddenError) return new Response("Forbidden", { status: 403 });
    throw e;
  }
}
