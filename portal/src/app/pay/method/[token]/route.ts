import { startSubscriptionMethodUpdate } from "@/notify/methodLink";
import { publicMessage } from "@/app/pay/publicPage";

export const dynamic = "force-dynamic";

/** Public per-company link: save a new card or bank account for one account on a Stripe page. */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  const r = await startSubscriptionMethodUpdate(token, process.env.PORTAL_BASE_URL ?? new URL(req.url).origin);
  return "url" in r ? Response.redirect(r.url, 303) : publicMessage(r.error);
}
