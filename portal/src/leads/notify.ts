import type { Lead } from "@prisma/client";
import { db } from "@/lib/db";
import { sendNotice } from "@/notify/send";
import { baseUrl } from "@/notify/payments";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Tells the pipeline owner about a lead that came in from a partner or the lead finder (not ones staff typed in). */
export async function notifyOwnerOfNewLead(lead: Lead, partnerName: string | null): Promise<void> {
  if (lead.source === "MANUAL") return;
  const row = await db.setting.findUnique({ where: { key: "leads" } });
  const ownerId = (row?.value as { ownerUserId?: string } | null)?.ownerUserId;
  const owner = ownerId ? await db.user.findUnique({ where: { id: ownerId } }) : null;
  if (!owner) return;
  const who = lead.companyName ? `${lead.companyName} (${lead.contactName})` : lead.contactName;
  const from = partnerName ? `from ${partnerName}` : "from the lead finder";
  const html = `<div style="font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:#1b1f24;max-width:560px"><p>Hi ${esc(owner.name.split(" ")[0])},</p><p>A new lead came in ${esc(from)}: <strong>${esc(who)}</strong>.</p><p><a href="${esc(`${baseUrl()}/leads/${lead.id}`)}">Open the lead</a></p></div>`;
  await sendNotice({ key: `lead-new:${lead.id}`, kind: "lead_new", to: { name: owner.name, email: owner.email }, email: { subject: `New lead: ${who}`, html } });
}
