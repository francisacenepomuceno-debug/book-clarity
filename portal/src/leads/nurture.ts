import type { Lead } from "@prisma/client";
import { db } from "@/lib/db";
import { ghlAddToWorkflow, ghlConfigured, ghlRemoveFromWorkflow, ghlUpsertContact } from "@/ghl/client";

/** The GHL workflow that follows up with leads who aren't ready. Set GHL_NURTURE_WORKFLOW_ID once the sequence exists. */
export const nurtureWorkflowId = () => process.env.GHL_NURTURE_WORKFLOW_ID?.trim() || null;

export type NurtureResult = "enrolled" | "removed" | "not_set_up" | "no_contact" | "unchanged" | "failed";

async function contactIdFor(lead: Lead): Promise<string | null> {
  if (lead.ghlContactId) return lead.ghlContactId;
  if (!lead.email && !lead.phone) return null;
  const id = await ghlUpsertContact({ name: lead.contactName, email: lead.email, phone: lead.phone });
  await db.lead.update({ where: { id: lead.id }, data: { ghlContactId: id } });
  return id;
}

/** Signs a lead up for the nurture sequence. Never throws: the lead's move must not fail because GHL did. */
export async function enrollInNurture(lead: Lead): Promise<NurtureResult> {
  const wf = nurtureWorkflowId();
  if (!wf || !ghlConfigured()) return "not_set_up";
  if (lead.nurtureEnrolledAt) return "unchanged";
  try {
    const cid = await contactIdFor(lead);
    if (!cid) return "no_contact";
    await ghlAddToWorkflow(cid, wf);
    await db.lead.update({ where: { id: lead.id }, data: { nurtureEnrolledAt: new Date() } });
    return "enrolled";
  } catch (e) {
    console.error(`[leads] nurture enroll ${lead.id}:`, (e as Error).message);
    return "failed";
  }
}

/** Takes a lead out of the sequence (they replied, or are being worked again). */
export async function removeFromNurture(lead: Lead): Promise<NurtureResult> {
  const wf = nurtureWorkflowId();
  if (!wf || !ghlConfigured() || !lead.nurtureEnrolledAt || !lead.ghlContactId) return "unchanged";
  try {
    await ghlRemoveFromWorkflow(lead.ghlContactId, wf);
    await db.lead.update({ where: { id: lead.id }, data: { nurtureEnrolledAt: null } });
    return "removed";
  } catch (e) {
    console.error(`[leads] nurture remove ${lead.id}:`, (e as Error).message);
    return "failed";
  }
}
