import { db } from "@/lib/db";
import { updatePaymentLink } from "@/notify/paymentLink";
import { subscriptionMethodLink } from "@/notify/methodLink";

/** One cell of a CSV. Anything a spreadsheet could run as a formula gets an apostrophe in front. */
const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;

export type PaymentLinkRow = { clientId: string; company: string; contact: string; email: string; status: string; packageName: string; link: string; accountLink: string };

/**
 * Every client who can use the "update payment method" page (has a Stripe customer, not ended), each with their own
 * permanent signed link: the same link the past-due reminders carry. Used to put an "Update payment method" button in
 * emails sent by hand. Anyone holding a link can open that one client's payment-update page, so it is Owner-only.
 */
export async function paymentLinkRows(baseUrl: string): Promise<PaymentLinkRow[]> {
  const clients = await db.client.findMany({
    where: { endedAt: null, stripeCustomerId: { not: null } },
    select: { id: true, name: true, companyName: true, email: true, status: true, stripeSubscriptionId: true, package: { select: { name: true } } },
  });
  clients.sort((a, b) => (a.companyName || a.name).localeCompare(b.companyName || b.name));
  return clients.map((c) => ({
    clientId: c.id,
    company: c.companyName ?? "",
    contact: c.name,
    email: c.email ?? "",
    status: c.status,
    packageName: c.package?.name ?? "",
    link: updatePaymentLink(c.id, baseUrl),
    /** Saves the new method on this company's own subscription only (empty when the client has no subscription on file). */
    accountLink: c.stripeSubscriptionId ? subscriptionMethodLink(c.stripeSubscriptionId, baseUrl) : "",
  }));
}

const COLUMNS = ["Company", "Contact name", "Email", "Status", "Package", "Payment update link", "This account only link"];

export function paymentLinksCsv(rows: PaymentLinkRow[]): string {
  const body = rows.map((r) => [r.company, r.contact, r.email, r.status, r.packageName, r.link, r.accountLink]);
  return [COLUMNS, ...body].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
