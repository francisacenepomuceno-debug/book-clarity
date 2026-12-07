import { db } from "@/lib/db";
import { requirePermission } from "@/auth/permissions";
import { fmtDate } from "@/lib/format";

/** Jose's recap, in the same order as the pinned "Leads updates" post in the WhatsApp group. */
export type WeeklyData = {
  onboarded: { name: string; on: Date }[];
  committed: { name: string; on: Date | null }[];
  active: { name: string; stage: string; note?: string | null }[];
  pending: { name: string; note?: string | null }[];
  partners: { name: string; leads: number }[];
  older: { name: string; why: string }[];
};

const line = (s: string) => `• ${s}`;
const section = (title: string, rows: string[]) => `*${title}*\n${rows.length ? rows.map(line).join("\n") : "• None"}`;

/** The recap as plain text, ready to paste into WhatsApp. */
export function weeklyUpdateText(d: WeeklyData, today: Date): string {
  return [
    `Leads update: ${fmtDate(today)}`,
    section("Recently onboarded", d.onboarded.map((x) => `${x.name} (${fmtDate(x.on)})`)),
    section("Recently committed", d.committed.map((x) => (x.on ? `${x.name} (${fmtDate(x.on)})` : x.name))),
    section("Current pipeline: active", d.active.map((x) => `${x.name}: ${x.stage}${x.note ? ` - ${x.note}` : ""}`)),
    section("Pending introductions", d.pending.map((x) => (x.note ? `${x.name} - ${x.note}` : x.name))),
    section("Networking / referral relationships", d.partners.map((x) => `${x.name} (${x.leads} lead${x.leads === 1 ? "" : "s"})`)),
    section("Older pipeline", d.older.map((x) => `${x.name}: ${x.why}`)),
  ].join("\n\n");
}

const label = (l: { companyName: string | null; contactName: string }) => l.companyName ? `${l.companyName} (${l.contactName})` : l.contactName;
const lastNote = (events: { kind: string; text: string | null }[]) => events.find((e) => e.kind === "NOTE")?.text?.slice(0, 120) ?? null;

export async function buildWeekly(now: Date = new Date()): Promise<WeeklyData> {
  await requirePermission("leads.view");
  const since = new Date(now.getTime() - 14 * 86400_000);
  const [leads, partners, done] = await Promise.all([
    db.lead.findMany({ include: { events: { orderBy: { createdAt: "desc" }, take: 8 } } }),
    db.referralPartner.findMany({ where: { active: true }, orderBy: { name: "asc" }, include: { _count: { select: { leads: true } } } }),
    db.onboarding.findMany({ where: { completedAt: { gte: since } }, include: { client: { select: { name: true, companyName: true } } }, orderBy: { completedAt: "desc" } }),
  ]);
  const doneClients = new Set(done.map((o) => o.clientId));
  return {
    onboarded: done.map((o) => ({ name: o.client.companyName || o.client.name, on: o.completedAt! })),
    committed: leads.filter((l) => l.committedAt && l.committedAt >= since && !(l.convertedClientId && doneClients.has(l.convertedClientId))).map((l) => ({ name: label(l), on: l.committedAt })),
    active: leads.filter((l) => l.stage === "DISCOVERY" || l.stage === "PROPOSAL_SENT").map((l) => ({ name: label(l), stage: l.stage === "DISCOVERY" ? "discovery" : "proposal sent", note: lastNote(l.events) })),
    pending: leads.filter((l) => l.stage === "NEW_LEAD" || l.stage === "PENDING_INTRO").map((l) => ({ name: label(l), note: lastNote(l.events) })),
    partners: partners.map((p) => ({ name: p.name, leads: p._count.leads })),
    older: leads.filter((l) => l.stage === "NURTURE" || l.stage === "LOST").map((l) => ({ name: label(l), why: l.stage === "NURTURE" ? "nurture" : `lost${l.lostReason ? ` (${l.lostReason})` : ""}` })),
  };
}
