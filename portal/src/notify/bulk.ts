import { db } from "@/lib/db";
import { ghlConfigured } from "@/ghl/client";
import { noticesOn } from "@/settings/launch";
import { sendNotice, type SendResult } from "@/notify/send";
import { updatePaymentLink } from "@/notify/paymentLink";
import { isSubscriptionId, subscriptionMethodLink } from "@/notify/methodLink";
import { getStripe } from "@/stripe/client";
import { baseUrl } from "@/notify/payments";

/**
 * One-off messages to a chosen list of clients, sent through GHL like every other portal notice (email, and a text when
 * the client has a phone number). The messages come from an uploaded CSV, so no client data or wording lives in the repo.
 * Each message may carry the client's own permanent "update payment method" link as a button.
 */

export type BulkRow = { line: number; email: string; company: string; subject: string; emailText: string; smsText: string; button: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** RFC 4180-style CSV: quoted fields may hold commas, doubled quotes and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let inQ = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQ) {
      if (c === '"') {
        if (src[i + 1] === '"') { cur += '"'; i++; } else inQ = false;
      } else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cur); cur = "";
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some((v) => v.trim() !== "")) rows.push(row);
  return rows;
}

const HEADERS: Record<string, keyof Omit<BulkRow, "line">> = {
  email: "email",
  company: "company",
  subject: "subject",
  "email text": "emailText",
  "text message": "smsText",
  "button label": "button",
};

export function parseBulkCsv(text: string): { rows: BulkRow[]; errors: string[] } {
  const all = parseCsv(text);
  if (all.length < 2) return { rows: [], errors: ["The file needs a header row and at least one message."] };
  const idx = new Map<keyof Omit<BulkRow, "line">, number>();
  all[0].forEach((h, i) => {
    const k = HEADERS[h.trim().toLowerCase()];
    if (k) idx.set(k, i);
  });
  const errors: string[] = [];
  for (const need of ["email", "subject", "emailText"] as const) {
    if (!idx.has(need)) errors.push(`Missing column: ${Object.entries(HEADERS).find(([, v]) => v === need)![0]}`);
  }
  if (errors.length) return { rows: [], errors };
  const get = (r: string[], k: keyof Omit<BulkRow, "line">) => (idx.has(k) ? (r[idx.get(k)!] ?? "").trim() : "");
  const rows: BulkRow[] = [];
  all.slice(1).forEach((r, n) => {
    const row: BulkRow = { line: n + 2, email: get(r, "email").toLowerCase(), company: get(r, "company"), subject: get(r, "subject"), emailText: get(r, "emailText"), smsText: get(r, "smsText"), button: get(r, "button") };
    if (!row.email || !row.subject || !row.emailText) errors.push(`Line ${row.line}: email, subject and email text are all required.`);
    else rows.push(row);
  });
  return { rows, errors };
}

/** Plain text to email HTML: blank lines split paragraphs, "- " lines become a list, the button is the client's own link. */
export function emailHtml(text: string, button?: { label: string; url: string }): string {
  const blocks = text.replace(/\r\n/g, "\n").split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const out = blocks.map((b) => {
    const bm = /^\[\[button:(.+?)\|(https?:\/\/\S+?)\]\]$/.exec(b);
    if (bm) return `<p style="margin:18px 0"><a href="${esc(bm[2])}" style="background:#1f2386;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">${esc(bm[1])}</a></p><p style="margin:0 0 14px;font-size:12px;color:#5b6573">Or open this link: ${esc(bm[2])}</p>`;
    const lines = b.split("\n").map((l) => l.trim());
    if (lines.every((l) => l.startsWith("- "))) return `<ul style="margin:0 0 14px;padding-left:20px">${lines.map((l) => `<li>${esc(l.slice(2))}</li>`).join("")}</ul>`;
    return `<p style="margin:0 0 14px">${lines.map(esc).join("<br>")}</p>`;
  });
  const btn = button
    ? `<p style="margin:18px 0"><a href="${esc(button.url)}" style="background:#1f2386;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">${esc(button.label)}</a></p><p style="margin:0 0 14px;font-size:12px;color:#5b6573">Or open this link: ${esc(button.url)}</p>`
    : "";
  return `<div style="font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:#1b1f24;max-width:560px">${out.join("")}${btn}</div>`;
}

/** Extra buttons inside an email: a line `{{button:Label|sub_xxx}}` becomes a button for that one account (subscription). */
const BUTTON_TAG = /\{\{button:([^|{}]+)\|([^{}]+)\}\}/g;
export const buttonTags = (text: string) => [...text.matchAll(BUTTON_TAG)].map((m) => ({ label: m[1].trim(), subscriptionId: m[2].trim() }));

function withButtons(text: string, baseUrl: string): string {
  return text.replace(BUTTON_TAG, (_m, label: string, id: string) => `[[button:${label.trim()}|${subscriptionMethodLink(id.trim(), baseUrl)}]]`);
}

/** The client's own "update payment method" link: for their one subscription when known, else the whole Stripe customer. */
const primaryLink = (c: { id: string; stripeSubscriptionId: string | null }) => (c.stripeSubscriptionId ? subscriptionMethodLink(c.stripeSubscriptionId, baseUrl()) : updatePaymentLink(c.id, baseUrl()));

/** Looks each named account up in Stripe so a mistyped or cancelled subscription is caught before anything is sent. */
async function checkSubscriptions(ids: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (const id of new Set(ids)) {
    if (!isSubscriptionId(id)) { out.set(id, `"${id}" is not a subscription id.`); continue; }
    try {
      const sub = await getStripe().subscriptions.retrieve(id);
      out.set(id, ["active", "past_due", "trialing", "unpaid"].includes(sub.status) ? null : `Subscription ${id} is ${sub.status}.`);
    } catch {
      out.set(id, `Subscription ${id} was not found in Stripe.`);
    }
  }
  return out;
}

export type BulkItem = {
  line: number;
  email: string;
  clientId: string | null;
  clientName: string | null;
  willEmail: boolean;
  willSms: boolean;
  subject: string;
  emailText: string;
  smsText: string;
  button: string;
  problem: string | null;
  note: string | null;
};

/** Matches each message to a client record by email (and company when several share one address). Changes nothing. */
/** Clients who must never get a bulk price or payment message: still onboarding, or prepaid by ACE. */
const HELD_STATUSES = new Set(["ONBOARDING", "PREPAID_ACE", "ACE_AWAITING_DECISION"]);
export async function heldReason(client: { id: string; status: string }): Promise<string | null> {
  if (client.status === "ONBOARDING") return "Held: this client is still onboarding, so no price or payment message goes out.";
  if (HELD_STATUSES.has(client.status)) return "Held: this is an ACE client (prepaid by ACE), so no price or payment message goes out.";
  const ob = await db.onboarding.findUnique({ where: { clientId: client.id }, select: { completedAt: true } });
  if (ob && !ob.completedAt) return "Held: this client's onboarding is not finished, so no price or payment message goes out.";
  return null;
}

export async function previewBulk(rows: BulkRow[]): Promise<BulkItem[]> {
  const items: BulkItem[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const base = { line: r.line, email: r.email, subject: r.subject, emailText: r.emailText, smsText: r.smsText, button: r.button };
    const matches = await db.client.findMany({ where: { email: { equals: r.email, mode: "insensitive" }, endedAt: null }, orderBy: { createdAt: "asc" } });
    let client = matches[0] ?? null;
    let note: string | null = null;
    if (matches.length > 1) {
      const co = r.company.toLowerCase();
      const byCo = co ? matches.find((m) => (m.companyName ?? m.name).toLowerCase().includes(co)) : undefined;
      client = byCo ?? matches.find((m) => m.stripeCustomerId) ?? matches[0];
      note = `${matches.length} client records share this email; using ${client.companyName ?? client.name}.`;
    }
    let problem: string | null = null;
    const tags = buttonTags(r.emailText);
    const bad = tags.length ? [...(await checkSubscriptions(tags.map((t) => t.subscriptionId))).values()].find(Boolean) ?? null : null;
    const held = client ? await heldReason(client) : null;
    if (!client) problem = "No active client has this email.";
    else if (held) problem = held;
    else if (bad) problem = bad;
    else if (seen.has(client.id)) problem = "This client appears twice in the file.";
    else if (r.button && !client.stripeCustomerId) problem = "Has no Stripe customer, so no payment link can be made.";
    if (!problem && tags.length) note = [note, `Buttons for: ${tags.map((t) => `${t.label} (${t.subscriptionId})`).join("; ")}`].filter(Boolean).join(" ");
    if (client) seen.add(client.id);
    items.push({
      ...base,
      clientId: client?.id ?? null,
      clientName: client ? (client.companyName ?? client.name) : null,
      willEmail: Boolean(client?.email),
      willSms: Boolean(r.smsText && client?.phone),
      problem,
      note,
    });
  }
  return items;
}

export type BulkReady = { ok: true } | { ok: false; error: string };

/** Notices that are off or unconfigured are recorded as skipped and never retried, so refuse before sending anything. */
export async function bulkReady(): Promise<BulkReady> {
  if (!(await noticesOn())) return { ok: false, error: "Client notices are off (Launch page). Nothing was sent, and nothing was recorded." };
  if (!ghlConfigured()) return { ok: false, error: "GHL is not configured. Nothing was sent." };
  if (process.env.NODE_ENV === "production" && !process.env.PORTAL_BASE_URL) return { ok: false, error: "PORTAL_BASE_URL is not set, so links would be wrong. Nothing was sent." };
  return { ok: true };
}

export const validBatch = (b: string) => /^[a-z0-9][a-z0-9-]{2,39}$/.test(b);

export type BulkOutcome = { line: number; email: string; clientName: string | null; result: SendResult | "NOT_SENT"; detail: string };

/** Stop starting new messages after this long, so the request never runs into the platform limit mid-message. */
export const SEND_BUDGET_MS = 240_000;
/** A claimed-but-unfinished notice older than this was cut off (the request died) and is not safe to repeat blindly. */
const INTERRUPTED_AFTER_MS = 10 * 60_000;

export async function sendBulk(batch: string, rows: BulkRow[], opts: { budgetMs?: number } = {}): Promise<BulkOutcome[]> {
  const items = await previewBulk(rows);
  const out: BulkOutcome[] = [];
  const started = Date.now();
  const budget = opts.budgetMs ?? SEND_BUDGET_MS;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (Date.now() - started > budget) {
      out.push({ line: it.line, email: it.email, clientName: it.clientName, result: "NOT_SENT", detail: "Stopped at the time limit. Press Send again: messages already sent are skipped." });
      continue;
    }
    if (it.problem || !it.clientId) { out.push({ line: it.line, email: it.email, clientName: it.clientName, result: "NOT_SENT", detail: it.problem ?? "No client" }); continue; }
    const client = await db.client.findUniqueOrThrow({ where: { id: it.clientId } });
    const prior = await db.notification.findUnique({ where: { key: `bulk:${batch}:${client.id}` } });
    if (prior?.status === "PENDING" && Date.now() - prior.createdAt.getTime() > INTERRUPTED_AFTER_MS) {
      out.push({ line: it.line, email: it.email, clientName: it.clientName, result: "NOT_SENT", detail: "An earlier attempt was cut off. Check the Notifications page to see whether it went out before sending again." });
      continue;
    }
    const url = it.button ? primaryLink(client) : "";
    const sms = it.smsText ? it.smsText.replace(/\{\{update_link\}\}/g, url) : undefined;
    const result = await sendNotice({
      key: `bulk:${batch}:${client.id}`,
      kind: "bulk_message",
      clientId: client.id,
      to: { name: client.name, email: client.email, phone: client.phone, ghlContactId: client.ghlContactId },
      email: { subject: it.subject, html: emailHtml(withButtons(it.emailText, baseUrl()), it.button ? { label: it.button, url } : undefined) },
      sms,
    });
    out.push({ line: it.line, email: it.email, clientName: it.clientName, result, detail: "" });
  }
  return out;
}

/**
 * Sends the first ready message to the signed-in Owner's own address (never the client's), subject marked [TEST], so the
 * sender, look and button can be checked in GHL before a real batch. Uses the first row's client link for the button.
 */
export async function sendBulkTest(rows: BulkRow[], me: { id: string; name: string; email: string }, stamp = Date.now()): Promise<SendResult | "NO_ROW"> {
  const it = (await previewBulk(rows)).find((i) => !i.problem && i.clientId);
  if (!it) return "NO_ROW";
  const client = await db.client.findUniqueOrThrow({ where: { id: it.clientId! } });
  const url = it.button ? primaryLink(client) : "";
  return sendNotice({
    key: `bulktest:${me.id}:${stamp}`,
    kind: "bulk_test",
    to: { name: me.name, email: me.email },
    email: { subject: `[TEST] ${it.subject}`, html: emailHtml(withButtons(it.emailText, baseUrl()), it.button ? { label: it.button, url } : undefined) },
  });
}
