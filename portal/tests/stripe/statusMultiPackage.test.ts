import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { refreshClientStatus } from "@/stripe/clientStatusSync";
import { resetDb } from "../helpers/db";

const d = (s: string) => new Date(s);
let n = 0;
let clientId = "";
const inv = (sub: string | null, o: Record<string, unknown>) =>
  db.invoice.create({ data: { stripeInvoiceId: `in_${++n}`, clientId, stripeSubscriptionId: sub, status: "paid", kind: "SUBSCRIPTION", subtotalCents: 1000, totalCents: 1000, periodStart: d("2026-12-01"), periodEnd: d("2027-01-01"), billedAt: d("2026-12-01"), ...o } });

beforeEach(async () => {
  await resetDb();
  n = 0;
  clientId = (await db.client.create({ data: { name: "Two Packages", stripeCustomerId: "cus_2", stripeSubscriptionId: "sub_a", status: "CURRENT" } })).id;
  await db.clientSubscription.createMany({ data: [{ clientId, stripeSubscriptionId: "sub_a" }, { clientId, stripeSubscriptionId: "sub_b" }] });
});

describe("client status with two packages", () => {
  it("a paid package doesn't hide an unpaid one, even when the paid bill is newer", async () => {
    await inv("sub_a", { status: "open", firstFailedAt: d("2026-12-04"), periodEnd: d("2027-01-01") });
    await inv("sub_b", { periodEnd: d("2027-01-15") });
    expect(await refreshClientStatus(clientId, d("2026-12-10"))).toBe("PAST_DUE");
  });

  it("is Current when every package's newest bill is paid", async () => {
    await inv("sub_a", {});
    await inv("sub_b", {});
    expect(await refreshClientStatus(clientId, d("2026-12-10"))).toBe("CURRENT");
  });

  it("an old unpaid bill is superseded by the same package's newer paid one", async () => {
    await inv("sub_a", { status: "open", firstFailedAt: d("2026-11-04"), periodEnd: d("2026-12-01") });
    await inv("sub_a", { periodEnd: d("2027-01-01") });
    expect(await refreshClientStatus(clientId, d("2026-12-10"))).toBe("CURRENT");
  });

  it("a bill from an ended package doesn't count while another package is live", async () => {
    await db.clientSubscription.update({ where: { stripeSubscriptionId: "sub_a" }, data: { endedAt: d("2026-12-04") } });
    await inv("sub_a", { status: "open", firstFailedAt: d("2026-12-04") });
    await inv("sub_b", {});
    expect(await refreshClientStatus(clientId, d("2026-12-10"))).toBe("CURRENT");
  });
});
