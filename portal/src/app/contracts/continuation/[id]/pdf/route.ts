import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { executedContinuationPdf } from "@/ace/agreement";

/** Owners and Super Admin: download a fully signed continuation agreement. */
export async function GET(_: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requirePermission("ace.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return new Response("Forbidden", { status: 403 });
    throw e;
  }
  const { id } = await ctx.params;
  const pdf = await executedContinuationPdf(id);
  if (!pdf) return new Response("This agreement isn't fully signed yet.", { status: 404 });
  return new Response(Buffer.from(pdf.bytes), {
    headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${pdf.filename}"`, "cache-control": "private, no-store" },
  });
}
