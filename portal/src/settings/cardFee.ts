import { db } from "@/lib/db";
import { DEFAULT_FEE_SETTINGS, type FeeSettings } from "@/domain/cardFee";

/**
 * Card-fee settings. The fee is always on (owner, 2026-11-30): it is added automatically to every monthly invoice
 * paid by credit card, outside the listed states. A rate of 0 stops it. Only the rate and the states are stored.
 */
export async function getFeeSettings(): Promise<FeeSettings> {
  const row = await db.setting.findUnique({ where: { key: "cardFee" } });
  return { ...DEFAULT_FEE_SETTINGS, ...((row?.value as Partial<FeeSettings> | null) ?? {}), enabled: true };
}
