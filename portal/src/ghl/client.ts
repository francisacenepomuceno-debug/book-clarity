/**
 * GoHighLevel API v2 client for Book Clarity's own GHL location (Private Integration token).
 * Never point this at another business's location.
 */
const BASE = "https://services.leadconnectorhq.com";
const VERSION = "2021-07-28";

export class GhlError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** The token from the environment, forgiving of stray spaces or line breaks (or a token pasted more than once). */
export function ghlToken(): string {
  return (process.env.GHL_API_TOKEN ?? "").trim().split(/\s+/)[0] ?? "";
}

/** Error text that is safe to log: anything shaped like a GHL token or an Authorization header is hidden. */
export function redactGhl(message: string): string {
  return message.replace(/Bearer\s+\S+(?:\s+pit-\S+)*/g, "Bearer [hidden]").replace(/pit-[A-Za-z0-9-]+/g, "[hidden]");
}

export function ghlConfigured(): boolean {
  return Boolean(ghlToken() && process.env.GHL_LOCATION_ID?.trim());
}

async function call<T>(path: string, body: unknown, f: typeof fetch): Promise<T> {
  const res = await f(`${BASE}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ghlToken()}`,
      Version: VERSION,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new GhlError(res.status, `GHL ${path} failed (${res.status}): ${text.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

async function get<T>(path: string, f: typeof fetch): Promise<T> {
  const res = await f(`${BASE}${path}`, {
    headers: { Authorization: `Bearer ${ghlToken()}`, Version: VERSION, Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new GhlError(res.status, `GHL ${path.split("?")[0]} failed (${res.status}): ${text.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

export type GhlCalendarEvent = {
  id: string;
  contactId?: string | null;
  calendarId?: string | null;
  startTime: string;
  appointmentStatus?: string | null;
  deleted?: boolean | null;
  /** The meeting's location, e.g. its Zoom link. */
  address?: string | null;
};

/** Appointments on one of Book Clarity's calendars between two times (needs calendars/events.readonly). */
export async function ghlCalendarEvents(calendarId: string, from: Date, to: Date, f: typeof fetch = fetch): Promise<GhlCalendarEvent[]> {
  const q = new URLSearchParams({ locationId: process.env.GHL_LOCATION_ID!.trim(), calendarId, startTime: String(from.getTime()), endTime: String(to.getTime()) });
  const r = await get<{ events?: GhlCalendarEvent[] }>(`/calendars/events?${q}`, f);
  return r.events ?? [];
}

/** Creates or updates a contact (matched by email/phone) and returns its id. */
export async function ghlUpsertContact(
  i: { name?: string | null; email?: string | null; phone?: string | null },
  f: typeof fetch = fetch,
): Promise<string> {
  const body: Record<string, string> = { locationId: process.env.GHL_LOCATION_ID!.trim() };
  if (i.name) body.name = i.name;
  if (i.email) body.email = i.email;
  if (i.phone) body.phone = i.phone;
  const r = await call<{ contact: { id: string } }>("/contacts/upsert", body, f);
  return r.contact.id;
}

/**
 * Returns the id of the contact to email an address through. GHL only accepts an `emailTo` that is on the contact, so:
 * if the address is already one of this contact's emails, it's this contact; otherwise it is added as an additional
 * email. If another contact in the location already has that address (GHL refuses duplicates), that contact is used.
 */
export async function ghlEnsureContactEmail(contactId: string, email: string, f: typeof fetch = fetch): Promise<string> {
  const r = await get<{ contact?: { email?: string | null; additionalEmails?: unknown } }>(`/contacts/${encodeURIComponent(contactId)}`, f);
  const want = email.trim().toLowerCase();
  const extra = Array.isArray(r.contact?.additionalEmails)
    ? (r.contact!.additionalEmails as unknown[]).map((e) => (typeof e === "string" ? e : (e as { email?: string } | null)?.email)).filter((e): e is string => !!e)
    : [];
  if ([r.contact?.email, ...extra].some((e) => e?.trim().toLowerCase() === want)) return contactId;
  const res = await f(`${BASE}/contacts/${encodeURIComponent(contactId)}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${ghlToken()}`, Version: VERSION, "Content-Type": "application/json", Accept: "application/json" },
    // GHL wants each additional email as an object, not a bare string.
    body: JSON.stringify({ additionalEmails: [...extra, email.trim()].map((e) => ({ email: e })) }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // Another contact already has this address: that is the contact to use.
    const owner = /duplicated contacts/i.test(text) ? /"contactId"\s*:\s*"([A-Za-z0-9]+)"/.exec(text)?.[1] : undefined;
    if (owner && owner !== contactId) return owner;
    throw new GhlError(res.status, `GHL /contacts update failed (${res.status}): ${text.slice(0, 300)}`);
  }
  return contactId;
}

/** Sends an email or SMS to a contact through GHL Conversations; returns the message id. */
export async function ghlSendMessage(
  i: { contactId: string; type: "Email" | "SMS"; subject?: string; html?: string; message?: string; emailTo?: string },
  f: typeof fetch = fetch,
): Promise<string> {
  const body: Record<string, string> = { type: i.type, contactId: i.contactId };
  if (i.type === "Email") {
    body.subject = i.subject ?? "";
    body.html = i.html ?? "";
    // Without this GHL uses the contact's primary email, which can differ from the address we have on file.
    if (i.emailTo) body.emailTo = i.emailTo;
  } else {
    body.message = i.message ?? "";
  }
  const r = await call<{ messageId: string }>("/conversations/messages", body, f);
  return r.messageId;
}

/** Free slots (start times, ISO strings in the given timezone) on a calendar between two times, earliest first. */
export async function ghlFreeSlots(calendarId: string, from: Date, to: Date, timezone: string, f: typeof fetch = fetch): Promise<string[]> {
  const q = new URLSearchParams({ startDate: String(from.getTime()), endDate: String(to.getTime()), timezone });
  const r = await get<Record<string, unknown>>(`/calendars/${calendarId}/free-slots?${q}`, f);
  const out: string[] = [];
  for (const v of Object.values(r)) {
    const slots = (v as { slots?: unknown } | null)?.slots;
    if (Array.isArray(slots)) for (const s of slots) if (typeof s === "string") out.push(s);
  }
  return out.sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
}

/** Books an appointment for a contact on a calendar (needs calendars/events.write). Returns the appointment id. */
export async function ghlCreateAppointment(
  i: { calendarId: string; contactId: string; startTime: string; assignedUserId?: string; title?: string; notify?: boolean },
  f: typeof fetch = fetch,
): Promise<{ id: string; address: string | null }> {
  const body: Record<string, unknown> = {
    calendarId: i.calendarId,
    locationId: process.env.GHL_LOCATION_ID!.trim(),
    contactId: i.contactId,
    startTime: i.startTime,
    appointmentStatus: "confirmed",
    toNotify: i.notify ?? false,
    ignoreDateRange: true,
  };
  if (i.assignedUserId) body.assignedUserId = i.assignedUserId;
  if (i.title) body.title = i.title;
  const r = await call<{ id: string; address?: string | null }>("/calendars/events/appointments", body, f);
  return { id: r.id, address: r.address ?? null };
}

/** Puts a contact into a GHL workflow (for example the lead nurture sequence). */
export async function ghlAddToWorkflow(contactId: string, workflowId: string, f: typeof fetch = fetch): Promise<void> {
  await call<unknown>(`/contacts/${encodeURIComponent(contactId)}/workflow/${encodeURIComponent(workflowId)}`, {}, f);
}

/** Takes a contact out of a GHL workflow. */
export async function ghlRemoveFromWorkflow(contactId: string, workflowId: string, f: typeof fetch = fetch): Promise<void> {
  const path = `/contacts/${encodeURIComponent(contactId)}/workflow/${encodeURIComponent(workflowId)}`;
  const res = await f(`${BASE}${path}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${ghlToken()}`, Version: VERSION, Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new GhlError(res.status, `GHL ${path.split("?")[0]} failed (${res.status}): ${text.slice(0, 300)}`);
  }
}
