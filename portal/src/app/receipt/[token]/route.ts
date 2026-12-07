import { db } from "@/lib/db";
import { verifyLink } from "@/lib/links";
import { receiptPdfFor } from "@/receipts/drive";
import { publicMessage } from "@/app/pay/publicPage";

export const dynamic = "force-dynamic";

/** Public link from the receipt email: the receipt as a PDF download. */
export async function GET(_: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  const id = verifyLink("receipt", token);
  const exists = id ? await db.receipt.findUnique({ where: { id }, select: { id: true } }) : null;
  const pdf = exists ? await receiptPdfFor(exists.id) : null;
  if (!pdf) return publicMessage("This receipt link isn't valid. Please contact Book Clarity.");
  return new Response(Buffer.from(pdf.bytes), {
    headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${pdf.filename.replace(/"/g, "")}"`, "cache-control": "private, no-store" },
  });
}
