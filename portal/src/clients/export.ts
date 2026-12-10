import { db } from "@/lib/db";

/** One cell of a CSV. Anything a spreadsheet could run as a formula gets an apostrophe in front. */
const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;

const COLUMNS = ["Company", "Contact name", "Email", "Phone", "Status", "Type", "Package", "Has intake answers"];

/** Every client with the contact details the portal holds, as a CSV (for checking lists against the portal). */
export async function clientListCsv(): Promise<string> {
  const clients = await db.client.findMany({
    select: { name: true, companyName: true, email: true, phone: true, status: true, type: true, importedIntakeAt: true, package: { select: { name: true } }, onboarding: { select: { intakeAt: true } } },
  });
  clients.sort((a, b) => (a.companyName || a.name).localeCompare(b.companyName || b.name));
  const rows = clients.map((c) => [
    c.companyName ?? "",
    c.name,
    c.email ?? "",
    c.phone ?? "",
    c.status,
    c.type,
    c.package?.name ?? "",
    c.importedIntakeAt || c.onboarding?.intakeAt ? "Yes" : "No",
  ]);
  return [COLUMNS, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
