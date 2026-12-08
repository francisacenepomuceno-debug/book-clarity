import { extractContactName, extractEmails, isSameDomain } from "./extract";

const UA = "BookClarityLeadFinder/1.0";
const PAGES = ["/", "/contact", "/about"];

const get = (fetchFn: typeof fetch, url: string) => fetchFn(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(8000), redirect: "follow" });

/** Disallowed path prefixes in the `User-agent: *` group of a robots.txt. */
function disallowed(robots: string): string[] {
  const out: string[] = [];
  let applies = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === "user-agent") applies = m[2].trim() === "*";
    else if (key === "disallow" && applies && m[2].trim()) out.push(m[2].trim());
  }
  return out;
}

/** Looks for a contact email and name on a business's own site. Any failure just means nothing was found. */
export async function enrichSite(website: string, fetchFn: typeof fetch = fetch): Promise<{ email?: string; contactName?: string }> {
  let origin: URL;
  try {
    origin = new URL(website);
  } catch {
    return {};
  }
  let blocked: string[] = [];
  try {
    const r = await get(fetchFn, new URL("/robots.txt", origin).href);
    if (r.ok) blocked = disallowed(await r.text());
  } catch {
    /* no robots.txt: allowed */
  }
  let contactName: string | undefined;
  let fallback: string | undefined;
  for (const path of PAGES) {
    if (blocked.some((p) => path.startsWith(p))) continue;
    try {
      const r = await get(fetchFn, new URL(path, origin).href);
      if (!r.ok || !(r.headers.get("content-type") ?? "").includes("text/html")) continue;
      const html = await r.text();
      contactName ??= extractContactName(html);
      const email = extractEmails(html, origin.hostname)[0];
      if (email && isSameDomain(email, origin.hostname)) return { email, ...(contactName ? { contactName } : {}) };
      fallback ??= email;
    } catch {
      /* timeout or network error: try the next page */
    }
  }
  return { ...(fallback ? { email: fallback } : {}), ...(contactName ? { contactName } : {}) };
}
