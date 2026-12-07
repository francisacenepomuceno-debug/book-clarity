import { db } from "@/lib/db";
import { randomUUID } from "node:crypto";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { fmtDate } from "@/lib/format";
import { sendNotice } from "@/notify/send";
import { writeAudit } from "@/audit/log";
import type { ActionResult } from "@/billing/discounts";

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

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The recap as an email body: section titles bold, one bullet per line. */
export function weeklyUpdateHtml(text: string): string {
  const blocks = text.split("\n\n").map((b, i) => {
    const [head, ...rest] = b.split("\n");
    if (i === 0) return `<p style="margin:0 0 16px;font-size:17px;font-weight:700">${esc(head)}</p>`;
    const title = head.replace(/^\*|\*$/g, "");
    return `<p style="margin:0 0 4px;font-weight:700">${esc(title)}</p><p style="margin:0 0 16px">${rest.map((r) => esc(r)).join("<br>")}</p>`;
  });
  return `<div style="font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:#1b1f24;max-width:600px">${blocks.join("")}</div>`;
}

/** Emails the weekly recap to every Owner and the Super Admin (Jose, Albert and you). Each press sends a fresh copy. */
export async function emailWeeklyUpdate(now: Date = new Date()): Promise<ActionResult<{ sent: number; total: number }>> {
  let actor;
  try {
    actor = await requirePermission("leads.add");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: "You don't have permission to do that." };
    throw e;
  }
  const people = await db.user.findMany({ where: { role: { in: ["OWNER", "SUPER_ADMIN"] } }, orderBy: { name: "asc" } });
  if (people.length === 0) return { ok: false, error: "No Owners to send it to." };
  const text = weeklyUpdateText(await buildWeekly(now), now);
  const html = weeklyUpdateHtml(text);
  const batch = randomUUID();
  let sent = 0;
  for (const u of people) {
    const r = await sendNotice({ key: `leads-weekly:${batch}:${u.id}`, kind: "leads_weekly", to: { name: u.name, email: u.email }, email: { subject: `Leads update: ${fmtDate(now)}`, html } });
    if (r === "SENT") sent++;
  }
  await writeAudit({ actorId: actor.id, action: "leads_weekly_email", entity: "Lead", entityId: batch, after: { sent, total: people.length } });
  return { ok: true, sent, total: people.length };
}
