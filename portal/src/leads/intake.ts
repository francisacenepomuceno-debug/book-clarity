import { createLeadRecord } from "@/leads/service";
import { recordRejectedLead } from "@/leads/rejected";
import { cleanEmail, cleanWebsite, inTargetState, MIN_ANNUAL_REVENUE_CENTS, normalizeState, phoneKey, revenueToCents, TARGET_STATES } from "@/leads/domain";

/** One prospect from the lead-finder bot. Mobile number and email are required; website is welcome but optional. */
export type BotLead = {
  externalId?: string;
  companyName?: string;
  contactName?: string;
  email?: string;
  phone?: string;
  /** "mobile" when the bot checked the number's type. Landlines and VoIP numbers are turned away. */
  phoneType?: string;
  website?: string;
  /** Required: the business must be in Florida or Georgia ("FL", "GA", "Florida" or "Georgia"). */
  state?: string;
  /** Kind of business, such as "Roofing" or "HVAC". */
  trade?: string;
  /** Estimated yearly revenue in dollars. Optional, but if given it must be at least $200,000. */
  estimatedAnnualRevenue?: number | string;
  sourceTag?: string;
  note?: string;
};

export type BotResult = { externalId?: string; status: "created" | "duplicate" | "rejected"; reason?: string; leadId?: string };

const NOT_MOBILE = /^(landline|fixed|fixed_line|voip|toll[_ -]?free|premium|pager|unknown_landline)$/i;
export const MAX_BATCH = 100;

export async function ingestBotLeads(items: BotLead[]): Promise<BotResult[]> {
  const out: BotResult[] = [];
  const rejections: Promise<void>[] = [];
  for (const raw of items.slice(0, MAX_BATCH)) {
    const externalId = raw.externalId?.trim() || undefined;
    const reject = (reason: string): BotResult => {
      rejections.push(recordRejectedLead(raw, reason));
      return { externalId, status: "rejected", reason };
    };
    const email = cleanEmail(raw.email);
    const key = phoneKey(raw.phone);
    if (!email) { out.push(reject("A valid email address is required.")); continue; }
    if (!key) { out.push(reject("A 10-digit US mobile number is required.")); continue; }
    if (raw.phoneType && NOT_MOBILE.test(raw.phoneType.trim())) { out.push(reject(`The number is a ${raw.phoneType.trim()}, not a mobile.`)); continue; }
    if (raw.website?.trim() && !cleanWebsite(raw.website)) { out.push(reject("The website address isn't valid. Leave it out if unknown.")); continue; }
    const state = normalizeState(raw.state);
    if (!state) { out.push(reject(`The state is required: send ${TARGET_STATES.join(" or ")}.`)); continue; }
    if (!inTargetState(state)) { out.push(reject(`Only ${TARGET_STATES.join(" and ")} businesses are wanted (this one is in ${state}).`)); continue; }
    const hasRevenue = raw.estimatedAnnualRevenue !== undefined && raw.estimatedAnnualRevenue !== null && raw.estimatedAnnualRevenue !== "";
    const revenue = hasRevenue ? revenueToCents(raw.estimatedAnnualRevenue) : null;
    if (hasRevenue && revenue === null) { out.push(reject("The estimated revenue isn't a number.")); continue; }
    if (revenue !== null && revenue < MIN_ANNUAL_REVENUE_CENTS) { out.push(reject(`Estimated revenue is under $${MIN_ANNUAL_REVENUE_CENTS / 100_000}k a year.`)); continue; }
    const contactName = raw.contactName?.trim() || raw.companyName?.trim();
    if (!contactName) { out.push(reject("A contact or company name is required.")); continue; }
    const r = await createLeadRecord({ contactName, companyName: raw.companyName, email, phone: raw.phone, website: raw.website, state, trade: raw.trade, estimatedRevenueCents: revenue, source: "BOT", sourceTag: raw.sourceTag?.trim() || "lead-finder", externalId, note: raw.note });
    if (r.ok) out.push({ externalId, status: "created", leadId: r.lead.id });
    else if (r.duplicate || /already received/i.test(r.error)) out.push({ externalId, status: "duplicate", reason: r.error });
    else out.push(reject(r.error));
  }
  await Promise.all(rejections);
  if (items.length > MAX_BATCH) for (const raw of items.slice(MAX_BATCH)) out.push({ externalId: raw.externalId, status: "rejected", reason: `Only ${MAX_BATCH} leads per request: send the rest again.` });
  return out;
}
