import { db } from "@/lib/db";
import { requirePermission } from "@/auth/permissions";

/**
 * Staff: finds clients by company, contact, email, phone, or a Stripe subscription/customer ID.
 * Every word typed has to match something, so "acme jane" narrows to Jane at Acme.
 */
export async function searchClients(query: string, limit = 60) {
  await requirePermission("clients.view");
  const words = query.trim().split(/\s+/).filter(Boolean).slice(0, 6);
  if (words.length === 0) return [];
  return db.client.findMany({
    where: {
      AND: words.map((w) => ({
        OR: [
          { name: { contains: w, mode: "insensitive" as const } },
          { companyName: { contains: w, mode: "insensitive" as const } },
          { email: { contains: w, mode: "insensitive" as const } },
          { phone: { contains: w } },
          { stripeSubscriptionId: w },
          { stripeCustomerId: w },
        ],
      })),
    },
    include: { package: true },
    orderBy: [{ companyName: { sort: "asc", nulls: "last" } }, { name: "asc" }],
    take: limit,
  });
}
