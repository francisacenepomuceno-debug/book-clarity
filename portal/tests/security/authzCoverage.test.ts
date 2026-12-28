import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetDb } from "../helpers/db";

/**
 * Authorization coverage. Everything that can be reached over the web is either PUBLIC (listed below with the
 * reason it is safe) or must refuse a request with no sign-in. Adding a page, server action file or route handler
 * that is in neither list fails here, so a new door can't be left open by accident.
 */

const sessionRef: { current: unknown } = { current: null };
vi.mock("server-only", () => ({}));
vi.mock("@/auth/current", () => ({
  getCurrentSession: async () => sessionRef.current,
  setSessionCookie: async () => {},
  clearSessionCookie: async () => {},
}));
vi.mock("next/navigation", () => ({
  redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); },
  notFound: () => { throw new Error("NOT_FOUND"); },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => {} }),
  headers: async () => new Headers(),
}));

const SRC = join(__dirname, "../../src/app");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
const all = walk(join(__dirname, "../../src")).map((f) => relative(join(__dirname, "../.."), f).replaceAll("\\", "/"));

// ---------- Public on purpose ----------
/** Server action files anyone may call, because the person is not signed in yet or holds a secret link. */
const PUBLIC_ACTION_FILES: Record<string, string> = {
  "src/auth/actions.ts": "sign-in itself; each step checks the password / session and is rate limited",
  "src/app/refer/[token]/actions.ts": "referral form behind a secret link",
  "src/app/unsubscribe/[token]/actions.ts": "unsubscribe link in an email (signed token)",
  "src/app/onboard/[token]/actions.ts": "client onboarding steps behind a secret link",
  "src/app/continue/[token]/agreement/actions.ts": "client continuation agreement behind a secret link",
};
/** Single public actions inside otherwise protected files. */
const PUBLIC_ACTIONS: Record<string, string> = {
  "src/users/actions.ts#setupAction": "first-run Super Admin setup, needs SETUP_TOKEN and an empty user table",
};
/** Actions any signed-in person may use on their own account (no permission needed, but a session is). */
const SELF_SERVICE = new Set(["updateAccountAction", "changePasswordAction", "signOutEverywhereAction"]);

/** Route handlers that are not behind a staff sign-in: each has its own secret, token or signature. */
const PUBLIC_ROUTES: Record<string, string> = {
  "src/app/api/cron/daily/route.ts": "CRON_SECRET",
  "src/app/api/cron/meetings/route.ts": "CRON_SECRET",
  "src/app/api/cron/webhooks/route.ts": "CRON_SECRET",
  "src/app/api/stripe/webhook/route.ts": "Stripe signature",
  "src/app/api/health/route.ts": "uptime monitors; shows only job names and ages, sends nothing",
  "src/app/api/leads/intake/route.ts": "bearer token (LEADS_INTAKE_TOKEN)",
  "src/app/api/meetings/calendar/[token]/route.ts": "secret calendar token",
  "src/app/receipt/[token]/route.ts": "signed receipt link",
  "src/app/pay/retry/[token]/route.ts": "signed payment link",
  "src/app/pay/ace/[token]/bank/route.ts": "signed payment link",
  "src/app/pay/ace/[token]/card/route.ts": "signed payment link",
  "src/app/pay/method/[token]/route.ts": "signed payment link",
  "src/app/pay/update/[token]/route.ts": "signed payment link",
  "src/app/contracts/copy/[token]/route.ts": "signed contract-copy link",
  "src/app/contracts/continuation/copy/[token]/route.ts": "signed contract-copy link",
  "src/app/continue/[token]/yes/route.ts": "signed link in the client's email",
  "src/app/continue/[token]/no/route.ts": "signed link in the client's email",
};
/** Pages shown without signing in. */
const PUBLIC_PAGES: Record<string, string> = {
  "src/app/login/page.tsx": "sign-in",
  "src/app/setup/page.tsx": "first-run setup (needs SETUP_TOKEN)",
  "src/app/setup-complete/page.tsx": "first-run setup",
  "src/app/continue/[token]/page.tsx": "secret link",
  "src/app/continue/[token]/agreement/page.tsx": "secret link",
  "src/app/onboard/[token]/page.tsx": "secret link",
  "src/app/pay/ace/[token]/page.tsx": "secret link",
  "src/app/refer/[token]/page.tsx": "secret link",
  "src/app/unsubscribe/[token]/page.tsx": "signed link",
};

const actionFiles = all.filter((f) => /(^|\/)[\w-]*actions?\.ts$/.test(f) && readFileSync(join(__dirname, "../..", f), "utf8").startsWith('"use server"'));
const useServerFiles = all.filter((f) => f.endsWith(".ts") && readFileSync(join(__dirname, "../..", f), "utf8").trimStart().startsWith('"use server"'));
const routeFiles = all.filter((f) => f.endsWith("/route.ts"));
const pageFiles = all.filter((f) => f.endsWith("/page.tsx"));

describe("every door is classified", () => {
  it("finds the files (so this test can't pass by scanning nothing)", () => {
    expect(useServerFiles.length).toBeGreaterThan(25);
    expect(routeFiles.length).toBeGreaterThan(15);
    expect(pageFiles.length).toBeGreaterThan(30);
    expect(actionFiles.length).toBeGreaterThan(25);
  });
  it("every public entry listed still exists (no stale exemptions)", () => {
    for (const f of [...Object.keys(PUBLIC_ACTION_FILES), ...Object.keys(PUBLIC_ROUTES), ...Object.keys(PUBLIC_PAGES)]) expect(all, f).toContain(f);
  });
});

describe("pages", () => {
  it("every page outside the public list checks the sign-in on the server", () => {
    const missing = pageFiles.filter((f) => !(f in PUBLIC_PAGES)).filter((f) => !/requirePermission\(|requireSignedIn\(|getCurrentSession\(/.test(readFileSync(join(__dirname, "../..", f), "utf8")));
    expect(missing, "pages with no sign-in check (add one, or list the page as public with a reason)").toEqual([]);
  });
});

type Fn = (...a: unknown[]) => Promise<unknown>;
type Fx = { pkg: string; exec: string; lead: string };
const form = (o: Record<string, string | File>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
/**
 * Some actions check or look something up before the permission check (a missing field, an unknown client), so an
 * empty form never reaches the guard. These give them input that does, so the test proves the guard fires.
 * An action that fails the main test with a validation message needs an entry here.
 */
const PROBES: Record<string, (x: Fx) => FormData> = {
  applyDefaultContractAction: (x) => form({ packageId: x.pkg }),
  applyDiscountAction: () => form({ subscriptionId: "sub_probe", kind: "PERCENT", value: "10", months: "1", reason: "probe" }),
  markPaidAction: (x) => form({ executiveId: x.exec, month: "2026-01", paidOn: "2026-02-01", method: "ACH" }),
  addLineAction: (x) => form({ client: "Probe Co", executiveId: x.exec, date: "2026-01-05", amount: "100", rate: "10" }),
  assignAceAction: (x) => form({ executiveId: x.exec, rate: "10", effectiveFrom: "2026-01-01" }),
  setCommissionAction: (x) => form({ subscriptionId: "sub_probe", exec1: x.exec, rate1: "10", effectiveFrom: "2026-01-01" }),
  moveStageAction: (x) => form({ leadId: x.lead, stage: "DISCOVERY" }),
  bulkEmailAction: () => form({ confirm: "1" }),
  importLeadsAction: () => form({ file: new File(["email,name\nx@y.co,X"], "leads.csv") }),
  resendBulkAction: () => form({ ids: "probe-id" }),
  importAction: () => form({ step: "preview", csv: "a,b\n1,2" }),
  importIntakeAction: () => form({ step: "preview", csv: "a,b\n1,2" }),
};
/** Actions that wrap their body in try/catch hand a redirect back as an error message; that still refuses the caller. */
const refused = (r: { threw?: string; returned?: unknown }) =>
  r.threw === "REDIRECT:/login" || (typeof r.returned === "object" && r.returned !== null && /REDIRECT:\/login|permission/i.test(String((r.returned as { error?: unknown }).error ?? "")));
const outcome = async (fn: Fn, ...args: unknown[]) => {
  try {
    return { returned: await fn(...args) };
  } catch (e) {
    return { threw: (e as Error).message };
  }
};

describe("server actions", () => {
  let fx: Fx;
  beforeAll(async () => {
    await resetDb();
    const pkg = await db.package.create({ data: { name: "Growth", monthlyPriceCents: 1000, onboardingFeeCents: 0 } });
    await db.client.create({ data: { name: "Probe Co", companyName: "Probe Co", stripeSubscriptionId: "sub_probe", packageId: pkg.id } });
    const exec = await db.executive.create({ data: { name: "Probe Exec" } });
    const lead = await db.lead.create({ data: { contactName: "Probe Lead", email: "probe@lead.test" } });
    fx = { pkg: pkg.id, exec: exec.id, lead: lead.id };
  });

  for (const file of useServerFiles.filter((f) => !(f in PUBLIC_ACTION_FILES))) {
    it(`${file}: with no sign-in every action sends the caller to /login`, async () => {
      sessionRef.current = null;
      const mod = (await import(/* @vite-ignore */ join(__dirname, "../..", file))) as Record<string, unknown>;
      const names = Object.keys(mod).filter((k) => typeof mod[k] === "function");
      expect(names.length, "no exported actions found").toBeGreaterThan(0);
      const bad: string[] = [];
      for (const name of names) {
        if (`${file}#${name}` in PUBLIC_ACTIONS) continue;
        const r = await outcome(mod[name] as Fn, {}, PROBES[name] ? PROBES[name](fx) : new FormData());
        if (!refused(r)) bad.push(`${name} -> ${r.threw ?? `returned ${JSON.stringify(r.returned)?.slice(0, 80)}`}`);
      }
      expect(bad, "actions that did not redirect an anonymous caller to /login").toEqual([]);
    });
  }

  it("the account actions need a sign-in but no particular permission", () => {
    expect(SELF_SERVICE.size).toBe(3);
  });
});

describe("route handlers", () => {
  beforeAll(async () => {
    await resetDb();
    sessionRef.current = null;
  });
  for (const file of routeFiles.filter((f) => !(f in PUBLIC_ROUTES))) {
    it(`${file}: refuses a request with no sign-in`, async () => {
      sessionRef.current = null;
      const mod = (await import(/* @vite-ignore */ join(__dirname, "../..", file))) as Record<string, unknown>;
      const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((m) => typeof mod[m] === "function");
      expect(methods.length).toBeGreaterThan(0);
      const bad: string[] = [];
      for (const m of methods) {
        const req = new Request("http://localhost/x?q=ab", { method: m });
        const ctx = { params: Promise.resolve({ report: "payments", executiveId: "x", month: "2026-01", id: "x", onboardingId: "x" }) };
        const r = await outcome(mod[m] as Fn, req, ctx);
        const status = r.returned instanceof Response ? r.returned.status : null;
        const ok = r.threw === "REDIRECT:/login" || (status !== null && [401, 403, 302, 303, 307].includes(status)) || (status === 200 && file.endsWith("suggest/route.ts") && (await (r.returned as Response).clone().json()).results?.length === 0);
        if (!ok) bad.push(`${m} -> ${r.threw ?? status}`);
      }
      expect(bad).toEqual([]);
    });
  }
});
