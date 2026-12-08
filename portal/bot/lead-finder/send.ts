import type { IntakeLead, SendSummary } from "./types";

const BATCH = 100;

/** POSTs leads to the portal intake in batches of up to 100 and totals the answers. With `maxCreated`, stops once that many were created (duplicates and rejects do not count) and reports how many were left unsent. Throws on an auth or server error. */
export async function sendLeads(leads: IntakeLead[], opts: { portalUrl: string; token: string; maxCreated?: number }, fetchFn: typeof fetch = fetch): Promise<SendSummary> {
  const total: SendSummary = { created: 0, duplicates: 0, rejected: 0, reasons: {} };
  const max = opts.maxCreated ?? Infinity;
  let i = 0;
  while (i < leads.length && total.created < max) {
    const size = Math.min(BATCH, max - total.created);
    const batch = leads.slice(i, i + size);
    i += size;
    const res = await fetchFn(`${opts.portalUrl.replace(/\/+$/, "")}/api/leads/intake`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.token}` },
      body: JSON.stringify({ leads: batch }),
    });
    if (res.status === 401) throw new Error("Portal rejected the token (401)");
    if (!res.ok) throw new Error(`Portal intake failed (${res.status})`);
    const data = (await res.json()) as { created: number; duplicates: number; rejected: number; results: { status: string; reason?: string }[] };
    total.created += data.created;
    total.duplicates += data.duplicates;
    total.rejected += data.rejected;
    for (const r of data.results) if (r.status === "rejected" && r.reason) total.reasons[r.reason] = (total.reasons[r.reason] ?? 0) + 1;
  }
  if (i < leads.length) total.unsent = leads.length - i;
  return total;
}
