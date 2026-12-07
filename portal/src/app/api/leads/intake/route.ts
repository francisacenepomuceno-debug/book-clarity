import { timingSafeEqual } from "node:crypto";
import { ingestBotLeads, type BotLead } from "@/leads/intake";

export const dynamic = "force-dynamic";

function authorized(req: Request): boolean {
  const secret = process.env.LEADS_INTAKE_TOKEN?.trim();
  const got = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !got) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The lead-finder bot sends prospects here: POST { "leads": [{ externalId, companyName, contactName, email, phone,
 * phoneType, website, sourceTag }] } (or one lead as the body), with `Authorization: Bearer $LEADS_INTAKE_TOKEN`.
 * Each lead needs an email and a mobile number; a website is optional. Duplicates of leads and clients are skipped.
 */
export async function POST(req: Request): Promise<Response> {
  if (!authorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Send JSON." }, { status: 400 });
  }
  const list = Array.isArray(body) ? body : Array.isArray((body as { leads?: unknown })?.leads) ? (body as { leads: unknown[] }).leads : body && typeof body === "object" ? [body] : null;
  if (!list || list.length === 0) return Response.json({ error: "Send a lead or a list of leads." }, { status: 400 });
  const results = await ingestBotLeads(list as BotLead[]);
  const count = (s: string) => results.filter((r) => r.status === s).length;
  return Response.json({ created: count("created"), duplicates: count("duplicate"), rejected: count("rejected"), results });
}
