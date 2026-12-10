import type { Lead } from "@prisma/client";
import { db } from "@/lib/db";
import { sendNotice } from "@/notify/send";
import { baseUrl } from "@/notify/payments";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Tells the pipeline owner about a lead that came in from a partner, the lead finder, or an existing client
 * (not ones staff found themselves). A referral by a client or a named person carries the lead's details and who referred them.
 */
export async function notifyOwnerOfNewLead(lead: Lead, partnerName: string | null, referrer: { name: string; isClient: boolean } | null = null, note: string | null = null, referrerPay: { name: string; ratePercent: number } | null = null): Promise<void> {
  if (lead.source === "MANUAL" && !referrer) return;
  const row = await db.setting.findUnique({ where: { key: "leads" } });
  const ownerId = (row?.value as { ownerUserId?: string } | null)?.ownerUserId;
  const owner = ownerId ? await db.user.findUnique({ where: { id: ownerId } }) : null;
  if (!owner) return;
  const who = lead.companyName ? `${lead.companyName} (${lead.contactName})` : lead.contactName;
  const from = referrer ? (referrer.isClient ? `referred by our client ${referrer.name}` : `referred by ${referrer.name}`) : partnerName ? `from ${partnerName}` : "from the lead finder";
  const details = referrer
    ? [["Contact", lead.contactName], ["Company", lead.companyName], ["Email", lead.email], ["Phone", lead.phone], ["Website", lead.website], [referrer.isClient ? "Referred by client" : "Referred by", referrer.name], ["Commission to the referrer", referrerPay ? `${referrerPay.name}, ${referrerPay.ratePercent}% if they become a client` : null], ["Note", note]]
        .filter(([, v]) => v)
        .map(([k, v]) => `<tr><td style="padding:2px 12px 2px 0;color:#5b6470">${k}</td><td>${esc(String(v))}</td></tr>`)
        .join("")
    : "";
  const table = details ? `<table style="border-collapse:collapse;margin:8px 0">${details}</table>` : "";
  const html = `<div style="font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:#1b1f24;max-width:560px"><p>Hi ${esc(owner.name.split(" ")[0])},</p><p>A new lead came in ${esc(from)}: <strong>${esc(who)}</strong>.</p>${table}<p><a href="${esc(`${baseUrl()}/leads/${lead.id}`)}">Open the lead</a></p></div>`;
  await sendNotice({ key: `lead-new:${lead.id}`, kind: "lead_new", to: { name: owner.name, email: owner.email }, email: { subject: referrer ? `New lead referred by ${referrer.name}: ${who}` : `New lead: ${who}`, html } });
}
