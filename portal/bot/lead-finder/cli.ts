import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { enrichSite } from "./enrich";
import { toIntakeLead } from "./filter";
import { makePhoneLookup } from "./phoneType";
import { DEFAULT_CITIES, discover } from "./places";
import { sendLeads } from "./send";
import { fillPhones, parseCsv, rowsToProspects } from "./sellbird";
import type { IntakeLead, Prospect } from "./types";

export const TRADES = ["roofing", "hvac", "plumbing", "electrical", "landscaping", "painting", "pest control", "cleaning"];
const STATES = ["FL", "GA"] as const;
/** Most new leads one run adds to the portal. The daily job runs once a day, so this is the daily limit. */
export const DAILY_LIMIT = 10;
type State = (typeof STATES)[number];

export type Args = { mode: "discover" | "import-sellbird"; trade: string; state: State; limit: number; dryRun: boolean; maxNew: number; file?: string };

/** The trade and state for a day: walks all trade x state pairs, one per UTC day. */
export function pickRotation(today: Date): { trade: string; state: State } {
  const pairs = TRADES.flatMap((trade) => STATES.map((state) => ({ trade, state })));
  return pairs[Math.floor(today.getTime() / 86_400_000) % pairs.length];
}

/** The state's cities, started from a different one each 16-day cycle, so a repeated pair digs into new places. */
export function citiesFor(state: State, today: Date): string[] {
  const cities = DEFAULT_CITIES[state];
  const offset = Math.floor(today.getTime() / 86_400_000 / (TRADES.length * STATES.length)) % cities.length;
  return [...cities.slice(offset), ...cities.slice(0, offset)];
}

export function parseArgs(argv: string[], today: Date = new Date()): Args {
  const flag = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const mode = argv[0] === "import-sellbird" ? "import-sellbird" : "discover";
  const picked = argv.includes("--rotate") ? pickRotation(today) : { trade: flag("trade"), state: flag("state")?.toUpperCase() };
  if (!picked.trade) throw new Error("Give --trade (for example roofing) or --rotate.");
  if (!STATES.includes(picked.state as State)) throw new Error("--state must be FL or GA.");
  const file = flag("file");
  if (mode === "import-sellbird" && !file) throw new Error("import-sellbird needs --file <export.csv>.");
  return { mode, trade: picked.trade, state: picked.state as State, limit: Number(flag("limit") ?? 50) || 50, dryRun: argv.includes("--dry-run"), maxNew: Number(flag("max-new") ?? DAILY_LIMIT) || DAILY_LIMIT, ...(file ? { file } : {}) };
}

type Deps = { fetchFn?: typeof fetch; log?: (msg: string) => void };

/** Runs the bot. Returns the process exit code. */
export async function run(argv: string[], env: Record<string, string | undefined>, deps: Deps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  const fetchFn = deps.fetchFn ?? fetch;
  try {
    const args = parseArgs(argv);
    const needs = [...(args.mode === "discover" ? ["GOOGLE_PLACES_API_KEY"] : []), ...(args.dryRun ? [] : ["PORTAL_URL", "LEADS_INTAKE_TOKEN"])];
    const missing = needs.filter((k) => !env[k]);
    if (missing.length) { log(`Missing environment variable(s): ${missing.join(", ")}`); return 1; }

    const tag = `lead-finder:${args.mode === "import-sellbird" ? "sellbird-" : ""}${args.trade.replace(/\s+/g, "-")}-${args.state}`.toLowerCase();
    let prospects: Prospect[];
    if (args.mode === "discover") {
      const found = await discover({ trade: args.trade, state: args.state, cities: citiesFor(args.state, new Date()), limit: args.limit, apiKey: env.GOOGLE_PLACES_API_KEY! }, fetchFn);
      found.sort((a, b) => Number(!!b.website) - Number(!!a.website));
      prospects = [];
      for (const p of found) {
        const got = p.website ? await enrichSite(p.website, fetchFn) : {};
        prospects.push({ ...p, email: got.email, contactName: got.contactName ?? p.contactName });
      }
      log(`Found ${found.length} businesses.`);
    } else {
      prospects = rowsToProspects(parseCsv(readFileSync(args.file!, "utf8")), { trade: args.trade, state: args.state });
      if (env.GOOGLE_PLACES_API_KEY) prospects = await fillPhones(prospects, env.GOOGLE_PLACES_API_KEY, fetchFn);
      log(`Read ${prospects.length} verified rows.`);
    }

    const lookup = makePhoneLookup(env, fetchFn);
    const leads: IntakeLead[] = [];
    const drops: Record<string, number> = {};
    for (const p of prospects) {
      const r = toIntakeLead(p, tag);
      if ("drop" in r) { drops[r.drop] = (drops[r.drop] ?? 0) + 1; continue; }
      if (lookup) r.lead.phoneType = await lookup(r.lead.phone);
      leads.push(r.lead);
    }
    log(`Dropped: ${Object.entries(drops).map(([k, n]) => `${k}: ${n}`).join(", ") || "none"}.`);

    if (args.dryRun) {
      log(`Would send ${leads.length} leads (dry run):`);
      for (const l of leads) log(`  ${l.companyName} <${l.email}> ${l.phone}${l.website ? ` ${l.website}` : ""}`);
      return 0;
    }
    const s = await sendLeads(leads, { portalUrl: env.PORTAL_URL!, token: env.LEADS_INTAKE_TOKEN!, maxCreated: args.maxNew }, fetchFn);
    log(`Sent: created ${s.created}, duplicates ${s.duplicates}, rejected ${s.rejected}.`);
    if (s.unsent) log(`Reached the limit of ${args.maxNew} new leads; ${s.unsent} found leads were left unsent.`);
    for (const [reason, n] of Object.entries(s.reasons)) log(`  rejected (${n}): ${reason}`);
    return 0;
  } catch (e) {
    log(`Error: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2), process.env).then((code) => process.exit(code));
}
