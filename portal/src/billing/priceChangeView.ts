import { currentPriceChange } from "@/billing/priceChanges";

export type PriceChangeView = {
  id: string;
  oldMonthlyCents: number;
  newMonthlyCents: number;
  effectiveAt: Date;
  packageSwitched: boolean;
  canCancel: boolean;
};

/** For the Packages page: a package's price change in progress, if any. It only changes the price new clients pay. */
export async function priceChangeView(packageId: string, now: Date = new Date()): Promise<PriceChangeView | null> {
  const c = await currentPriceChange(packageId, now);
  if (!c) return null;
  return {
    id: c.id,
    oldMonthlyCents: c.oldMonthlyCents,
    newMonthlyCents: c.newMonthlyCents,
    effectiveAt: c.effectiveAt,
    packageSwitched: !!c.packageSwitchedAt,
    canCancel: !c.packageSwitchedAt,
  };
}
