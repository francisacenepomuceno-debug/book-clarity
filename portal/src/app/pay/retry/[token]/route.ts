import { startRetryPayment } from "@/notify/retryPayment";
import { publicMessage } from "@/app/pay/publicPage";

export const dynamic = "force-dynamic";

/** Public link from failed-payment emails: pay the unpaid invoice with a new card or bank account. */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  const r = await startRetryPayment(token, process.env.PORTAL_BASE_URL ?? new URL(req.url).origin);
  return "url" in r ? Response.redirect(r.url, 303) : publicMessage(r.error);
}
