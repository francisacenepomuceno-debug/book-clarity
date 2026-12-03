import { NextResponse } from "next/server";
import { searchClients } from "@/clients/search";

export const dynamic = "force-dynamic";

/** Staff search-as-you-type: the few best-matching clients for the top search box. */
export async function GET(req: Request) {
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim();
  if (q.length < 2) return NextResponse.json({ results: [] });
  try {
    const rows = await searchClients(q, 8);
    return NextResponse.json({
      results: rows.map((c) => ({
        id: c.id,
        href: `/clients/${c.stripeSubscriptionId ?? c.id}`,
        title: c.companyName || c.name,
        sub: [c.companyName ? c.name : null, c.email].filter(Boolean).join(" · "),
        status: c.status,
      })),
    });
  } catch {
    return NextResponse.json({ results: [] }, { status: 401 });
  }
}
