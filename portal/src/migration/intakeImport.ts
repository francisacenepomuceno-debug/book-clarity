import { db } from "@/lib/db";
import { requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { csvRecords } from "@/migration/commissionImport";

/**
 * Imports the GHL "Client Intake Form" answers (the "BC Client Intake Form Data" sheet, downloaded as CSV) into each
 * client's record. The sheet's columns line up with the portal's own intake questions, so each answer is filed under the
 * portal's wording. Answers are kept as the client typed them (only YES/NO is tidied). Nothing here touches the
 * onboarding pipeline: the answers sit on the client, next to the portal's own intake answers if there are any.
 */

type Field = { keys: string[]; label: string };

/** Sheet column (start of its heading, lower case) → the portal's intake question. A label can have several sheet columns. */
export const INTAKE_FIELDS: Field[] = [
  { keys: ["job title"], label: "Job Title" },
  { keys: ["do you have a business website"], label: "Do you have a business website?" },
  { keys: ["website"], label: "Website" },
  { keys: ["business structure"], label: "Business Structure (if multiple, choose Other and specify)" },
  { keys: ["others (please specify)"], label: "Other business structure (please specify)" },
  { keys: ["industry"], label: "Industry" },
  { keys: ["year established"], label: "Year Established" },
  { keys: ["business ein"], label: "Business EIN (Employer Identification Number)" },
  { keys: ["state of incorporation"], label: "State of Incorporation" },
  { keys: ["do you have another business"], label: "Do you have another business?" },
  { keys: ["how much revenue"], label: "How much revenue does your other business make?" },
  { keys: ["fiscal year end"], label: "Fiscal Year End" },
  { keys: ["accounting method"], label: "Accounting Method" },
  { keys: ["current accounting software"], label: "Current Accounting Software" },
  { keys: ["other accounting software"], label: "Other accounting software (please specify)" },
  { keys: ["do you need assistance with accounting software"], label: "Do you need assistance with accounting software setup or transition?" },
  { keys: ["balance sheet"], label: "Balance Sheet available?" },
  { keys: ["income statement"], label: "Income Statement (Profit & Loss) available?" },
  { keys: ["cash flow statement"], label: "Cash Flow Statement available?" },
  { keys: ["previous tax returns"], label: "Previous Tax Returns available?" },
  { keys: ["number of bank accounts"], label: "Number of Bank Accounts" },
  { keys: ["number of credit card accounts"], label: "Number of Credit Card Accounts" },
  { keys: ["do you have existing loans"], label: "Do you have existing loans or lines of credit?" },
  { keys: ["how many existing loan"], label: "Number of existing loans or lines of credit" },
  { keys: ["which type"], label: "Which type of loans or lines of credit?" },
  { keys: ["bank transactions"], label: "Average number of monthly bank transactions" },
  { keys: ["credit card transaction"], label: "Average number of monthly credit card transactions" },
  { keys: ["are there any high-volume transaction periods"], label: "Are there any high-volume transaction periods?" },
  { keys: ["specify in months"], label: "Specify the months with high volume" },
  { keys: ["number of employees"], label: "Number of Employees" },
  { keys: ["number of 1099"], label: "Number of 1099 contractors" },
  { keys: ["frequency of payroll"], label: "Frequency of Payroll" },
  { keys: ["payroll software"], label: "Payroll Software" },
  { keys: ["specify payroll software"], label: "Specify payroll software used" },
  { keys: ["do you provide employee benefits"], label: "Do you provide employee benefits?" },
  { keys: ["specify employee benefits"], label: "Specify employee benefits given" },
  { keys: ["types of reports needed"], label: "Types of Reports Needed" },
  { keys: ["custom reports", "specify report needed"], label: "Specify the reports needed" },
  { keys: ["frequency of reports"], label: "Frequency of Reports" },
  { keys: ["do you have any specific financial goals"], label: "Do you have any specific financial goals or challenges?" },
  { keys: ["specify financial goals"], label: "Specify your financial goals or challenges" },
  { keys: ["preferred method of communication"], label: "Preferred Method of Communication" },
  { keys: ["preferred meeting frequency"], label: "Preferred Meeting Frequency" },
  { keys: ["payor name"], label: "Payor name" },
  { keys: ["payor email"], label: "Payor email" },
];

export type IntakeAnswer = { question: string; answer: string };
export type IntakeReady = { line: number; clientId: string; clientName: string; business: string; answers: IntakeAnswer[]; replaces: boolean; /** Found by a similar (not identical) name or email: worth a look before saving. */ similar?: boolean };
export type IntakeProblem = { line: number; client: string; error: string };
export type IntakePlan = { ready: IntakeReady[]; skipped: IntakeProblem[]; problems: IntakeProblem[]; error?: string; /** How many client rows the file held. */ rows?: number };

const head = (s: string) => s.toLowerCase().replace(/\.{3}|…/g, "").replace(/\s+/g, " ").replace(/[:\s]+$/, "").trim();
const lc = (s: string) => s.trim().toLowerCase();
/** A business name reduced to what identifies it: no punctuation, no "LLC"/"Inc"/"The". */
export const bizKey = (s: string) =>
  s.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w && !["llc", "inc", "incorporated", "corp", "corporation", "co", "company", "ltd", "the", "pllc", "lp", "llp"].includes(w)).join(" ");
/** "IAQ, Inc. Dba Duct Doctor" is known by both names. */
const bizNames = (s: string) =>
  s.split(/\s+d\/?b\/?a\s+/i).flatMap((part) => {
    // Typing slips in the name: "2. " numbering in front, an email address typed in, a city in brackets.
    const tidy = part.replace(/@\S*/g, " ").replace(/^\s*\d+\s*[.)]\s+/, "");
    return [tidy, tidy.replace(/\([^)]*\)/g, " ")].map(bizKey);
  }).filter((k, i, all) => k && all.indexOf(k) === i);

/** Words that don't tell two businesses apart ("Duct Doctor Services" and "Duct Doctor" are the same company). */
const GENERIC = new Set(["service", "services", "group", "solutions", "solution", "enterprises", "enterprise", "holdings", "holding", "associates", "professional", "professionals", "and"]);
/** bizKey with the generic words and the spaces removed, so "Duct Doctor Services" and "DuctDoctor" compare equal. */
const looseBiz = (key: string) => key.split(" ").filter((w) => w && !GENERIC.has(w)).join("");
/** Gmail ignores dots and "+tags"; other providers ignore "+tags". */
const emailKey = (e: string) => {
  const [local = "", domain = ""] = lc(e).split("@");
  const plain = local.split("+")[0];
  return `${/^(gmail|googlemail)\.com$/.test(domain) ? plain.replace(/\./g, "") : plain}@${domain}`;
};
/** "Last, First M." and "First Last Jr" both become first + last. */
const personKey = (s: string): string | null => {
  const flipped = s.includes(",") ? s.split(",").reverse().join(" ") : s;
  const t = flipped.toLowerCase().replace(/[^a-z\s'-]/g, " ").split(/\s+/).filter((w) => w.length > 1 && !["jr", "sr", "ii", "iii", "iv"].includes(w));
  return t.length >= 2 ? `${t[0]} ${t[t.length - 1]}` : null;
};
const tidy = (v: string) => {
  const t = v.trim();
  return /^(yes|no)$/i.test(t) ? t.toUpperCase() : t;
};

export async function planIntakeImport(csv: string): Promise<IntakePlan> {
  await requirePermission("onboarding.manage");
  const records = csvRecords(csv);
  const at = records.findIndex((r) => r.some((c) => head(c) === "business name"));
  if (at < 0) return { ready: [], skipped: [], problems: [], error: 'This doesn\'t look like the intake sheet: no "Business Name" column. Download it from Google Sheets as File → Download → CSV.' };
  const header = records[at].map(head);
  const col = (name: string) => header.indexOf(name);
  const cBiz = col("business name"), cName = col("full name"), cEmail = col("email"), cPayorEmail = col("payor email");
  const fieldCols = INTAKE_FIELDS.map((f) => ({ f, cols: f.keys.map((k) => header.findIndex((h) => h === k || h.startsWith(k))).filter((i) => i >= 0) }));
  if (cEmail < 0 && cBiz < 0) return { ready: [], skipped: [], problems: [], error: "The sheet needs a Business Name or Email column." };

  const clients = await db.client.findMany({ select: { id: true, name: true, companyName: true, email: true, onboarding: { select: { intakeAt: true, intake: true } }, importedIntake: true } });
  const ready = new Map<string, IntakeReady>();
  const skipped: IntakeProblem[] = [];
  const problems: IntakeProblem[] = [];
  const rows = records.slice(at + 1).filter((r) => r.some((c) => c.trim())).length;

  for (const [i, r] of records.slice(at + 1).entries()) {
    if (!r.some((c) => c.trim())) continue;
    const line = at + 2 + i;
    const cell = (c: number) => (c >= 0 ? (r[c] ?? "").trim() : "");
    const business = cell(cBiz);
    const contact = cell(cName);
    const label = business || contact || cell(cEmail) || `line ${line}`;
    const keys = bizNames(business);
    const emails = [lc(cell(cEmail)), lc(cell(cPayorEmail))].filter(Boolean);
    const nameMatch = (c: (typeof clients)[number]) => keys.some((k) => [c.companyName, c.name].filter(Boolean).some((n) => bizNames(n!).includes(k)));

    type C = (typeof clients)[number];
    const looseKeys = keys.map(looseBiz).filter((k) => k.length >= 3);
    const clientLoose = (c: C) => [c.companyName, c.name].filter(Boolean).flatMap((n) => bizNames(n!)).map(looseBiz).filter((k) => k.length >= 3);
    // Exact matches first, then similar ones. A step that finds exactly one client decides; several is ambiguous.
    const steps: { similar?: boolean; run: () => C[] }[] = [
      { run: () => { const f = clients.filter((c) => c.email && emails.includes(lc(c.email))); return f.length > 1 ? f.filter(nameMatch) : f; } },
      { run: () => (keys.length ? clients.filter(nameMatch) : []) },
      { run: () => (contact ? clients.filter((c) => lc(c.name) === lc(contact)) : []) },
      { similar: true, run: () => { const ks = new Set(emails.map(emailKey)); return clients.filter((c) => c.email && ks.has(emailKey(c.email))); } },
      { similar: true, run: () => clients.filter((c) => clientLoose(c).some((k) => looseKeys.includes(k))) },
      { similar: true, run: () => clients.filter((c) => clientLoose(c).some((k) => looseKeys.some((a) => Math.min(a.length, k.length) >= 6 && (a.includes(k) || k.includes(a))))) },
      { similar: true, run: () => { const pk = contact ? personKey(contact) : null; return pk ? clients.filter((c) => personKey(c.name) === pk) : []; } },
    ];
    let found: C[] = [];
    let similar = false;
    for (const st of steps) {
      const hit = st.run();
      if (hit.length) { found = hit; similar = !!st.similar; break; }
    }
    if (found.length === 0) { problems.push({ line, client: label, error: "No client in the portal matches this name or email, even allowing for small differences (LLC/Inc, spacing, a different email spelling)." }); continue; }
    if (found.length > 1) { problems.push({ line, client: label, error: `Matches ${found.length} clients (${found.map((c) => c.companyName || c.name).join(", ")}). Make the business name match exactly, or add it on the client's page.` }); continue; }
    const c = found[0];

    if (c.onboarding?.intakeAt && Array.isArray(c.onboarding.intake) && c.onboarding.intake.length > 0) { skipped.push({ line, client: label, error: `${c.companyName || c.name} already has intake answers from the portal.` }); continue; }

    const answers: IntakeAnswer[] = [];
    for (const { f, cols } of fieldCols) {
      const v = cols.map(cell).find(Boolean);
      if (v) answers.push({ question: f.label, answer: tidy(v) });
    }
    if (answers.length === 0) { problems.push({ line, client: label, error: "This row has no answers." }); continue; }

    const earlier = ready.get(c.id);
    if (earlier) problems.push({ line: earlier.line, client: earlier.business, error: `Same client as line ${line}; the later row is used.` });
    ready.set(c.id, { line, clientId: c.id, clientName: c.companyName || c.name, business: label, answers, replaces: !!c.importedIntake, similar });
  }
  return { ready: [...ready.values()], skipped, problems, rows };
}

/** Writes the answers onto each client. Re-checked from the file at apply time, so importing the same file twice changes nothing. */
export async function applyIntakeImport(ready: IntakeReady[], now: Date = new Date()): Promise<{ applied: number; names: string[] }> {
  const actor = await requirePermission("onboarding.manage");
  let applied = 0;
  const names: string[] = [];
  for (const r of ready) {
    await db.client.update({ where: { id: r.clientId }, data: { importedIntake: r.answers, importedIntakeAt: now } });
    applied++;
    names.push(r.clientName);
  }
  if (applied) await writeAudit({ actorId: actor.id, action: "intake_imported", entity: "Client", entityId: "bulk", after: { clients: applied } });
  return { applied, names };
}
