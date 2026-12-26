"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import type { LeadStage } from "@prisma/client";
import { addLead, addLeadNote, backfillLeadCommission, convertLead, moveLeadStage, setLeadSettings, updateLead } from "@/leads/service";
import { addPartner, setPartnerActive, setPartnerNotifyOwner } from "@/leads/partners";
import { emailLeads } from "@/leads/bulk";
import { importLeads } from "@/leads/import";
import { emailWeeklyUpdate } from "@/leads/weekly";
import { addRejectedNote, deleteRejectedLead } from "@/leads/rejected";
import { STAGES } from "@/leads/domain";

export type LeadFormResult = { ok?: boolean; error?: string; id?: string; message?: string; warning?: string; url?: string };
const str = (v: FormDataEntryValue | null) => String(v ?? "").trim();
const done = (path = "/leads"): LeadFormResult => { revalidatePath(path); return { ok: true }; };
const stageOf = (v: FormDataEntryValue | null): LeadStage | null => (STAGES.some((s) => s.key === v) ? (v as LeadStage) : null);

export async function addLeadAction(_: LeadFormResult, f: FormData): Promise<LeadFormResult> {
  const r = await addLead({ contactName: str(f.get("contactName")), companyName: str(f.get("companyName")) || null, email: str(f.get("email")) || null, phone: str(f.get("phone")) || null, website: str(f.get("website")) || null, partnerId: str(f.get("partnerId")) || null, referredByClientId: str(f.get("referredByClientId")) || null, referredByName: str(f.get("referredByName")) || null, referrerCommission: f.get("referrerEarns") === "on" ? { ratePercent: Number(str(f.get("referrerRate")) || 10), payeeName: str(f.get("referrerPayee")) || null } : null, sourceTag: str(f.get("sourceTag")) || null, note: str(f.get("note")) || null });
  if (!r.ok) return { error: r.error };
  revalidatePath("/leads");
  return { ok: true, id: r.leadId };
}

export async function moveStageAction(_: LeadFormResult, f: FormData): Promise<LeadFormResult> {
  const to = stageOf(f.get("stage"));
  if (!to) return { error: "Pick a stage." };
  const r = await moveLeadStage(str(f.get("leadId")), to, { reason: str(f.get("reason")), note: str(f.get("note")) });
  if (!r.ok) return { error: r.error };
  revalidatePath("/leads");
  revalidatePath(`/leads/${str(f.get("leadId"))}`);
  return { ok: true, message: r.nurture === "enrolled" ? "Moved, and signed up for the nurture follow-up." : r.nurture === "removed" ? "Moved, and taken out of the nurture follow-up." : r.nurture === "failed" ? "Moved, but the nurture follow-up couldn't be updated in GHL." : undefined };
}

export async function addNoteAction(_: LeadFormResult, f: FormData): Promise<LeadFormResult> {
  const r = await addLeadNote(str(f.get("leadId")), str(f.get("text")));
  if (!r.ok) return { error: r.error };
  return done(`/leads/${str(f.get("leadId"))}`);
}

export async function updateLeadAction(_: LeadFormResult, f: FormData): Promise<LeadFormResult> {
  const shares: { executiveId: string; ratePercent: number }[] = [];
  const newPeople: { name: string; ratePercent: number }[] = [];
  const execs = await db.executive.findMany({ select: { id: true, name: true } });
  for (const i of [1, 2, 3]) {
    const name = str(f.get(`person${i}`)).replace(/\s+/g, " ");
    const pct = str(f.get(`rate${i}`));
    if (!name && !pct) continue;
    if (!name) return { error: `Row ${i} has a rate (${pct}) but no person. Clear the rate, or pick or type a name.` };
    if (!pct) return { error: `Enter a rate for ${name}, or clear their name.` };
    const rate = Number(pct);
    if (!Number.isFinite(rate)) return { error: "Enter commission rates as numbers, such as 5." };
    if (!(rate > 0 && rate <= 30)) return { error: `${name}'s rate is ${pct}%. It must be more than 0 and at most 30. If you don't want ${name} on this lead, clear their name and rate.` };
    // A name already in commissions is that person; anything else is added when the lead is saved.
    const known = execs.find((e) => e.name.toLowerCase() === name.toLowerCase());
    if (known) shares.push({ executiveId: known.id, ratePercent: rate });
    else newPeople.push({ name, ratePercent: rate });
  }
  const r = await updateLead(str(f.get("leadId")), { contactName: str(f.get("contactName")), companyName: str(f.get("companyName")) || null, email: str(f.get("email")) || null, phone: str(f.get("phone")) || null, website: str(f.get("website")) || null, nextFollowUpOn: str(f.get("nextFollowUpOn")) || null, discountNote: str(f.get("discountNote")) || null, shares, newPeople });
  if (!r.ok) return { error: r.error };
  return done(`/leads/${str(f.get("leadId"))}`);
}

export async function convertLeadAction(_: LeadFormResult, f: FormData): Promise<LeadFormResult> {
  const r = await convertLead(str(f.get("leadId")), str(f.get("packageId")) || null);
  if (!r.ok) return { error: r.error };
  revalidatePath("/leads");
  revalidatePath("/onboarding");
  return { ok: true, url: r.url, warning: r.warning };
}

export async function addPartnerAction(_: LeadFormResult, f: FormData): Promise<LeadFormResult> {
  const r = await addPartner({ name: str(f.get("name")), email: str(f.get("email")), phone: str(f.get("phone")), executiveId: str(f.get("executiveId")), notes: str(f.get("notes")) });
  if (!r.ok) return { error: r.error };
  return done("/leads/partners");
}

export async function togglePartnerAction(_: LeadFormResult, f: FormData): Promise<LeadFormResult> {
  const r = await setPartnerActive(str(f.get("partnerId")), f.get("active") === "1");
  if (!r.ok) return { error: r.error };
  return done("/leads/partners");
}

export async function togglePartnerNotifyAction(_: LeadFormResult, f: FormData): Promise<LeadFormResult> {
  const r = await setPartnerNotifyOwner(str(f.get("partnerId")), f.get("notify") === "1");
  if (!r.ok) return { error: r.error };
  return done("/leads/partners");
}

export async function leadSettingsAction(_: LeadFormResult, f: FormData): Promise<LeadFormResult> {
  const r = await setLeadSettings({ ownerUserId: str(f.get("ownerUserId")) || null, ownerExecutiveId: str(f.get("ownerExecutiveId")) || null, botCommission: str(f.get("botCommission")) });
  if (!r.ok) return { error: r.error };
  return done();
}

export async function backfillCommissionAction(): Promise<LeadFormResult> {
  const r = await backfillLeadCommission();
  if (!r.ok) return { error: r.error };
  revalidatePath("/leads");
  return { ok: true, message: r.updated ? `Set the commission on ${r.updated} lead${r.updated === 1 ? "" : "s"}.` : "Nothing to change." };
}

export async function bulkEmailAction(_: LeadFormResult, f: FormData): Promise<LeadFormResult> {
  if (f.get("confirm") !== "1") return { error: "Tick the box to confirm you want to email this whole list." };
  const r = await emailLeads({ stage: str(f.get("stage")) || undefined, source: str(f.get("source")) || undefined, partnerId: str(f.get("partnerId")) || undefined, website: f.get("website") === "yes" || f.get("website") === "no" ? (f.get("website") as "yes" | "no") : undefined, state: str(f.get("state")) || undefined, q: str(f.get("q")) || undefined }, { subject: str(f.get("subject")), message: str(f.get("message")) });
  if (!r.ok) return { error: r.error };
  revalidatePath("/leads");
  return { ok: true, message: `Emailed ${r.sent} of ${r.total} lead${r.total === 1 ? "" : "s"}${r.skipped ? ` (${r.skipped} skipped: notices are off, or GHL isn't connected)` : ""}.` };
}

export async function addRejectedNoteAction(_: LeadFormResult, f: FormData): Promise<LeadFormResult> {
  const r = await addRejectedNote(str(f.get("rejectedId")), str(f.get("text")));
  if (!r.ok) return { error: r.error };
  return done("/leads/rejected");
}

export async function deleteRejectedAction(_: LeadFormResult, f: FormData): Promise<LeadFormResult> {
  const r = await deleteRejectedLead(str(f.get("rejectedId")));
  if (!r.ok) return { error: r.error };
  return done("/leads/rejected");
}

export async function emailWeeklyAction(): Promise<LeadFormResult> {
  const r = await emailWeeklyUpdate();
  if (!r.ok) return { error: r.error };
  if (r.sent === 0) return { error: "Nothing went out. Client notices may be off (Launch page) or GHL isn't set up." };
  return { ok: true, message: `Emailed to ${r.sent} of ${r.total} Owners.` };
}

export async function importLeadsAction(_: LeadFormResult, f: FormData): Promise<LeadFormResult> {
  const file = f.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose the CSV file." };
  if (file.size > 1_000_000) return { error: "That file is too big for a lead list." };
  const r = await importLeads(await file.text(), str(f.get("partnerId")) || null);
  if (!r.ok) return { error: r.error };
  revalidatePath("/leads");
  const { added, skipped, total, affiliatesAdded } = r.result;
  const why = skipped.slice(0, 30).map((x) => `Row ${x.row} ${x.who}: ${x.why}`).join("\n");
  return { ok: true, message: `Added ${added} of ${total}.${affiliatesAdded.length ? ` New affiliates added to commissions (ask them for a W-9): ${affiliatesAdded.join(", ")}.` : ""}${skipped.length ? ` Skipped ${skipped.length}:\n${why}${skipped.length > 30 ? `\n…and ${skipped.length - 30} more` : ""}` : ""}` };
}
