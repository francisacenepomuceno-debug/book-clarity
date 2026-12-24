"use server";

import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { bulkReady, parseBulkCsv, previewBulk, sendBulk, validBatch, type BulkItem, type BulkOutcome } from "@/notify/bulk";

export type PreviewState = { error?: string; items?: BulkItem[]; csv?: string; parseErrors?: string[] };
export type SendState = { error?: string; outcomes?: BulkOutcome[] };

async function gate() {
  try {
    return await requirePermission("reports.view");
  } catch (e) {
    if (e instanceof ForbiddenError) return null;
    throw e;
  }
}

export async function previewAction(_p: PreviewState, fd: FormData): Promise<PreviewState> {
  if (!(await gate())) return { error: "Only Owners and the Super Admin can send messages." };
  const csv = String(fd.get("csv") ?? "");
  const { rows, errors } = parseBulkCsv(csv);
  if (rows.length === 0) return { error: errors[0] ?? "No messages found in the file.", parseErrors: errors };
  return { items: await previewBulk(rows), csv, parseErrors: errors };
}

export async function sendAction(_p: SendState, fd: FormData): Promise<SendState> {
  const actor = await gate();
  if (!actor) return { error: "Only Owners and the Super Admin can send messages." };
  const batch = String(fd.get("batch") ?? "").trim().toLowerCase();
  if (!validBatch(batch)) return { error: "Give the batch a short name of 3 to 40 letters, numbers or dashes, such as jan-2027-prices." };
  if (fd.get("confirm") !== "yes") return { error: "Tick the box to confirm you checked the preview." };
  const { rows, errors } = parseBulkCsv(String(fd.get("csv") ?? ""));
  if (rows.length === 0 || errors.length) return { error: errors[0] ?? "No messages found in the file." };
  const ready = await bulkReady();
  if (!ready.ok) return { error: ready.error };
  const outcomes = await sendBulk(batch, rows);
  const count = (r: string) => outcomes.filter((o) => o.result === r).length;
  await writeAudit({ actorId: actor.id, action: "bulk_message_sent", entity: "Client", entityId: batch, after: { total: outcomes.length, sent: count("SENT"), skipped: count("SKIPPED"), failed: count("FAILED"), duplicate: count("DUPLICATE"), notSent: count("NOT_SENT") } });
  return { outcomes };
}
