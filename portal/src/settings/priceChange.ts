import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import type { ActionResult } from "@/billing/discounts";

const KEY = "priceChangeExistingClients";

/**
 * Whether a scheduled package price increase also reaches CURRENT clients (the 30-day notice email and the move to the
 * new price). Held by default: the package itself still switches on the start date, so new clients get the new price,
 * but nobody is emailed or moved until an Owner turns this on.
 */
export async function existingClientsOn(): Promise<boolean> {
  const row = await db.setting.findUnique({ where: { key: KEY } });
  return (row?.value as { on?: boolean } | null)?.on === true;
}

export async function setExistingClientsOn(on: boolean): Promise<ActionResult> {
  let actor;
  try {
    actor = await requirePermission("ace.manage");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "Only Owners and the Super Admin can change this." };
    throw e;
  }
  const before = await existingClientsOn();
  const value = { on } as unknown as Prisma.InputJsonValue;
  await db.setting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  await writeAudit({ actorId: actor.id, action: "price_change_existing_clients_set", entity: "Setting", entityId: KEY, before: { on: before }, after: { on } });
  return { ok: true };
}
