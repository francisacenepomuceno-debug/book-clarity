import { ForbiddenError, requirePermission, type SessionUser } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { db } from "@/lib/db";
import { createLeadRecord } from "@/leads/service";

export const IMPORT_MAX = 300;

/** Splits CSV text into rows of cells. Handles quotes, doubled quotes, commas and line breaks inside quotes, and a leading BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

const HEADERS: Record<string, "name" | "company" | "email" | "phone" | "note"> = {
  name: "name", contact: "name", contactname: "name", fullname: "name",
  company: "company", companyname: "company", business: "company",
  email: "email", emailaddress: "email",
  phone: "phone", mobile: "phone", phonenumber: "phone", cell: "phone",
  note: "note", notes: "note", comments: "note",
};

export type ImportRow = { name: string; company: string; email: string; phone: string; note: string };

/** Reads the leads out of CSV text. The first row must name the columns (Name, Company, Email, Phone, Notes). */
export function leadsFromCsv(text: string): { rows: ImportRow[]; error?: string } {
  const all = parseCsv(text);
  if (all.length < 2) return { rows: [], error: "The file has no rows. The first row must be the column names: Name, Company, Email, Phone, Notes." };
  const cols = all[0].map((h) => HEADERS[h.toLowerCase().replace(/[^a-z]/g, "")]);
  if (!cols.includes("name")) return { rows: [], error: "The first row needs a Name column (also Company, Email, Phone, Notes)." };
  const rows = all.slice(1).map((r) => {
    const o: ImportRow = { name: "", company: "", email: "", phone: "", note: "" };
    cols.forEach((k, i) => { if (k && r[i]) o[k] = r[i].trim(); });
    return o;
  });
  return { rows };
}

export type ImportResult = { added: number; skipped: { row: number; who: string; why: string }[]; total: number };

/**
 * Staff: adds many leads from a spreadsheet, all credited to one referral partner. Each row goes through the same checks as
 * Add a lead (an email or phone is needed; people already a lead or client are skipped, never duplicated). The Notes
 * column becomes the lead's first note. A partner set to "don't email the owner" (Albert) sends no notice per lead.
 */
export async function importLeads(csv: string, partnerId: string): Promise<{ ok: true; result: ImportResult } | { ok: false; error: string }> {
  let actor: SessionUser;
  try {
    actor = await requirePermission("leads.add");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "You don't have permission to do that." };
    throw e;
  }
  if (!(await db.referralPartner.findUnique({ where: { id: partnerId } }))) return { ok: false, error: "Choose who these leads are from." };
  const parsed = leadsFromCsv(csv);
  if (parsed.error) return { ok: false, error: parsed.error };
  if (parsed.rows.length > IMPORT_MAX) return { ok: false, error: `That file has ${parsed.rows.length} rows. Import at most ${IMPORT_MAX} at a time.` };
  const result: ImportResult = { added: 0, skipped: [], total: parsed.rows.length };
  let n = 1;
  for (const r of parsed.rows) {
    n++;
    const who = r.name || r.company || `row ${n}`;
    if (!r.name && !r.company) { result.skipped.push({ row: n, who, why: "No name." }); continue; }
    const first = (r.phone.match(/\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/) ?? [""])[0];
    const out = await createLeadRecord(
      { contactName: r.name || r.company, companyName: r.company || null, email: r.email || null, phone: first || null, source: "PARTNER", partnerId, note: r.note || null },
      actor,
    );
    if (out.ok) result.added++;
    else result.skipped.push({ row: n, who, why: out.error });
  }
  await writeAudit({ actorId: actor.id, action: "leads_imported", entity: "ReferralPartner", entityId: partnerId, after: { total: result.total, added: result.added, skipped: result.skipped.length } });
  return { ok: true, result };
}
