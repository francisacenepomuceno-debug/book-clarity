import type { Prospect } from "./types";

/** Parses RFC 4180 CSV into one object per row, keyed by the header row. */
export function parseCsv(text: string): Record<string, string>[] {
  const src = text.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      rows.push(row); row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows.filter((r) => r.some((v) => v.trim() !== ""));
  if (!header) return [];
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), r[i] ?? ""])));
}

const host = (url?: string) => {
  try {
    return new URL(url ?? "").hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return undefined;
  }
};

/** Maps `sellbird export` rows to prospects. Only verified emails come through; unknown columns are ignored. */
export function rowsToProspects(rows: Record<string, string>[], opts: { trade: string; state: "FL" | "GA" }): Prospect[] {
  return rows
    .filter((r) => r.email?.trim() && r.email_status?.trim().toLowerCase() === "verified")
    .map((r) => {
      const email = r.email.trim();
      const website = r.website?.trim() || undefined;
      const name = [r.first_name, r.last_name].map((s) => s?.trim()).filter(Boolean).join(" ");
      return {
        externalId: `sellbird:${host(website) ?? email.toLowerCase()}`,
        companyName: r.company_name?.trim() || email,
        contactName: name || undefined,
        email,
        website,
        phone: r.phone?.trim() || undefined,
        state: opts.state,
        trade: opts.trade,
      };
    });
}

/** Fills a missing phone from Google Places, only when the listing's website is the same site as the prospect's. */
export async function fillPhones(prospects: Prospect[], apiKey: string, fetchFn: typeof fetch = fetch): Promise<Prospect[]> {
  const out: Prospect[] = [];
  for (const p of prospects) {
    const want = host(p.website);
    if (p.phone || !want) { out.push(p); continue; }
    try {
      const res = await fetchFn("https://places.googleapis.com/v1/places:searchText", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Goog-Api-Key": apiKey, "X-Goog-FieldMask": "places.websiteUri,places.nationalPhoneNumber" },
        body: JSON.stringify({ textQuery: `${p.companyName} ${p.state}` }),
      });
      if (!res.ok) { out.push(p); continue; }
      const data = (await res.json()) as { places?: { websiteUri?: string; nationalPhoneNumber?: string }[] };
      const hit = data.places?.find((x) => host(x.websiteUri) === want && x.nationalPhoneNumber);
      out.push(hit ? { ...p, phone: hit.nationalPhoneNumber } : p);
    } catch {
      out.push(p);
    }
  }
  return out;
}
