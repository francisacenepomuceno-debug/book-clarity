import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import type { ActionResult } from "@/billing/discounts";
import { sendNotice } from "@/notify/send";
import { leadsForFilter, type LeadFilter } from "@/leads/queries";
import { pipelineWorker } from "@/leads/service";
import { writeAudit } from "@/audit/log";

const FORBIDDEN = { ok: false as const, error: "You don't have permission to do that." };
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const BULK_MAX = 200;

/** One email to every lead with an email in a filtered list. Goes out through GHL like every other notice. */
export async function emailLeads(f: LeadFilter, i: { subject: string; message: string }): Promise<ActionResult<{ sent: number; skipped: number; total: number }>> {
  const actor = await pipelineWorker();
  if (!actor) return FORBIDDEN;
  const subject = i.subject.trim().slice(0, 200);
  const message = i.message.trim().slice(0, 5000);
  if (!subject || !message) return { ok: false, error: "Write the subject and the message." };
  const leads = (await leadsForFilter(f, BULK_MAX + 1)).filter((l) => !l.convertedClientId);
  if (leads.length === 0) return { ok: false, error: "No leads with an email address match this list." };
  if (leads.length > BULK_MAX) return { ok: false, error: `That list has more than ${BULK_MAX} leads. Narrow it with the filters first.` };
  const batch = randomUUID();
  let sent = 0;
  for (const l of leads) {
    const body = message.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
    const html = `<div style="font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:#1b1f24;max-width:560px"><p style="margin:0 0 14px">Hi ${esc(l.contactName.split(" ")[0])},</p>${body}<p style="margin:18px 0 0">Thank you,<br>Book Clarity</p></div>`;
    const r = await sendNotice({ key: `lead-bulk:${batch}:${l.id}`, kind: "lead_bulk", to: { name: l.contactName, email: l.email, phone: l.phone, ghlContactId: l.ghlContactId }, email: { subject, html } });
    if (r === "SENT") {
      sent++;
      await db.leadEvent.create({ data: { leadId: l.id, kind: "NOTE", text: `Emailed: ${subject}`, authorId: actor.id, authorName: actor.name } });
    }
  }
  await writeAudit({ actorId: actor.id, action: "leads_bulk_email", entity: "Lead", entityId: batch, after: { filter: f, subject, total: leads.length, sent } });
  return { ok: true, sent, skipped: leads.length - sent, total: leads.length };
}
