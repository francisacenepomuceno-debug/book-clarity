import { createSign } from "node:crypto";

/**
 * A small Google Drive client for filing receipts (no SDK): a service account signs a JWT, trades it for an access
 * token, and calls the Drive v3 REST API. Works in shared drives too.
 */
const SCOPE = "https://www.googleapis.com/auth/drive";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";

/** The "Client Receipts" folder Book Clarity shared with the service account. */
export const DEFAULT_RECEIPTS_FOLDER_ID = "1mS55hR1FgEqE0jwk8ROGObRz4omPWKe-";
export const receiptsFolderId = () => process.env.GOOGLE_DRIVE_RECEIPTS_FOLDER_ID?.trim() || DEFAULT_RECEIPTS_FOLDER_ID;

type Key = { client_email: string; private_key: string };
function key(): Key | null {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try {
    const k = JSON.parse(raw) as Partial<Key>;
    return k.client_email && k.private_key ? { client_email: k.client_email, private_key: k.private_key.replace(/\\n/g, "\n") } : null;
  } catch {
    return null;
  }
}
export const driveConfigured = () => key() !== null;

let cached: { token: string; expires: number } | null = null;
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");

async function accessToken(): Promise<string> {
  const k = key();
  if (!k) throw new Error("Google Drive isn't set up (GOOGLE_SERVICE_ACCOUNT_JSON is missing).");
  if (cached && cached.expires > Date.now() + 60_000) return cached.token;
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iss: k.client_email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })}`;
  const sig = createSign("RSA-SHA256").update(unsigned).sign(k.private_key).toString("base64url");
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${sig}` }),
  });
  const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
  if (!res.ok || !j.access_token) throw new Error(`Google sign-in failed: ${j.error_description ?? res.status}`);
  cached = { token: j.access_token, expires: Date.now() + (j.expires_in ?? 3600) * 1000 };
  return j.access_token;
}

async function api<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { ...init, headers: { ...(init.headers ?? {}), authorization: `Bearer ${await accessToken()}` } });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 200);
    try {
      msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? msg;
    } catch {
      /* keep raw text */
    }
    throw new Error(`Google Drive ${res.status}: ${msg}`);
  }
  return JSON.parse(text) as T;
}

const q = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

/** Finds a folder by name inside `parentId`, or creates it. Returns its id. */
export async function ensureFolder(parentId: string, name: string): Promise<string> {
  const query = `name = '${q(name)}' and '${q(parentId)}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const found = await api<{ files: { id: string }[] }>(`${API}/files?${new URLSearchParams({ q: query, fields: "files(id)", supportsAllDrives: "true", includeItemsFromAllDrives: "true", pageSize: "1" })}`);
  if (found.files[0]) return found.files[0].id;
  const made = await api<{ id: string }>(`${API}/files?supportsAllDrives=true&fields=id`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: [parentId] }),
  });
  return made.id;
}

/** Uploads a PDF into a folder. Returns the new file's id. */
export async function uploadPdf(folderId: string, filename: string, bytes: Uint8Array): Promise<string> {
  const boundary = `bc${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const meta = JSON.stringify({ name: filename, parents: [folderId], mimeType: "application/pdf" });
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`),
    Buffer.from(bytes),
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const r = await api<{ id: string }>(`${UPLOAD}/files?uploadType=multipart&supportsAllDrives=true&fields=id`, {
    method: "POST",
    headers: { "content-type": `multipart/related; boundary=${boundary}` },
    body,
  });
  return r.id;
}
