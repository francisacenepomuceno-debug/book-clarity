"use server";

import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { revalidatePath } from "next/cache";
import { cancelScheduled, easternToDate, runDueBulk, scheduleBulk } from "@/notify/scheduled";
import { bulkReady, parseBulkCsv, previewBulk, sendBulk, sendBulkTest, validBatch, type BulkItem, type BulkOutcome } from "@/notify/bulk";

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

export type TestState = { error?: string; ok?: string };

/** Sends the first message to the signed-in Owner's own email so the GHL sender and look can be checked. */
export async function testAction(_p: TestState, fd: FormData): Promise<TestState> {
  const actor = await gate();
  if (!actor) return { error: "Only Owners and the Super Admin can send messages." };
  const { rows } = parseBulkCsv(String(fd.get("csv") ?? ""));
  if (rows.length === 0) return { error: "No messages found in the file." };
  const ready = await bulkReady();
  if (!ready.ok) return { error: ready.error };
  const r = await sendBulkTest(rows, { id: actor.id, name: actor.name, email: actor.email });
  if (r === "NO_ROW") return { error: "No message in the file is ready to send (see the preview)." };
  if (r !== "SENT") return { error: `The test was not sent (${r}). See the Notifications page.` };
  await writeAudit({ actorId: actor.id, action: "bulk_message_test", entity: "Client", entityId: actor.id, after: { to: "self" } });
  return { ok: `Test sent to ${actor.email}. Open it and check the From address and the button.` };
}

export type ScheduleState = { error?: string; ok?: string };

/** Saves the previewed batch to be sent by the 15-minute job at the chosen Eastern time. */
export async function scheduleAction(_p: ScheduleState, fd: FormData): Promise<ScheduleState> {
  const actor = await gate();
  if (!actor) return { error: "Only Owners and the Super Admin can send messages." };
  const batch = String(fd.get("batch") ?? "").trim().toLowerCase();
  if (!validBatch(batch)) return { error: "Give the batch a short name of 3 to 40 letters, numbers or dashes, such as jan-2027-prices." };
  if (fd.get("confirm") !== "yes") return { error: "Tick the box to confirm you checked the preview." };
  const sendAt = easternToDate(String(fd.get("date") ?? ""), String(fd.get("time") ?? ""));
  if (!sendAt) return { error: "Choose the date and time to send (Eastern time)." };
  const { rows, errors } = parseBulkCsv(String(fd.get("csv") ?? ""));
  if (rows.length === 0 || errors.length) return { error: errors[0] ?? "No messages found in the file." };
  const ready = await bulkReady();
  if (!ready.ok) return { error: ready.error };
  if ((await previewBulk(rows)).every((i) => i.problem)) return { error: "No message in the file is ready to send (see the preview)." };
  const r = await scheduleBulk(batch, rows, sendAt, actor.id);
  if (!r.ok) return { error: r.error };
  revalidatePath("/send-message");
  return { ok: `Scheduled. ${rows.length} message${rows.length === 1 ? "" : "s"} will go out at the chosen time (the portal checks every 15 minutes, so it can be up to 15 minutes late). Held and problem rows are skipped when it sends.` };
}

export async function cancelScheduledAction(fd: FormData): Promise<void> {
  const actor = await gate();
  if (!actor) return;
  await cancelScheduled(String(fd.get("id") ?? ""), actor.id);
  revalidatePath("/send-message");
}

/** Sends a scheduled batch now instead of waiting for the next 15-minute run. */
export async function sendScheduledNowAction(fd: FormData): Promise<void> {
  const actor = await gate();
  if (!actor) return;
  await runDueBulk({ onlyId: String(fd.get("id") ?? ""), actorId: actor.id });
  revalidatePath("/send-message");
}
