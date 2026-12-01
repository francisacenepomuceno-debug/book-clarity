import { ForbiddenError } from "@/auth/permissions";
import { commissionStatementPdf } from "@/commissions/statementPdf";

/** Owners and Super Admin: one executive's monthly commission statement as a PDF. */
export async function GET(_: Request, ctx: { params: Promise<{ executiveId: string; month: string }> }) {
  const { executiveId, month } = await ctx.params;
  try {
    const pdf = await commissionStatementPdf(executiveId, month);
    if (!pdf) return new Response("No statement for that month.", { status: 404 });
    return new Response(Buffer.from(pdf.bytes), {
      headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${pdf.filename}"`, "cache-control": "private, no-store" },
    });
  } catch (e) {
    if (e instanceof ForbiddenError) return new Response("Forbidden", { status: 403 });
    throw e;
  }
}
