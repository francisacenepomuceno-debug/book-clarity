import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { addLead, addLeadNote, backfillLeadCommission, convertLead, countLeadsNeedingCommission, createLeadRecord, moveLeadStage, setLeadSettings, updateLead } from "@/leads/service";
import { addPartner, partnerForToken, referralUrl, setPartnerNotifyOwner, submitReferral } from "@/leads/partners";
import { ingestBotLeads } from "@/leads/intake";
import { addRejectedNote, deleteRejectedLead, listRejectedLeads } from "@/leads/rejected";
import { emailLeads } from "@/leads/bulk";
import { leadForUnsubscribeToken, unsubscribeLead, unsubscribeUrl } from "@/leads/unsubscribe";
import { saveOnboardingSettings, getOnboardingSettings } from "@/settings/onboarding";
import { buildWeekly } from "@/leads/weekly";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const sent = vi.hoisted(() => ({ list: [] as { key: string; kind: string; to: { email?: string | null }; email?: { subject: string; html: string } }[] }));
vi.mock("@/notify/send", () => ({ sendNotice: vi.fn(async (n: (typeof sent.list)[number]) => { sent.list.push(n); return "SENT"; }) }));
const ghl = vi.hoisted(() => ({ added: [] as string[], removed: [] as string[], configured: true }));
vi.mock("@/ghl/client", () => ({
  ghlConfigured: () => ghl.configured,
  ghlUpsertContact: vi.fn(async () => "ghl_contact_1"),
  ghlAddToWorkflow: vi.fn(async (c: string, w: string) => { ghl.added.push(`${c}:${w}`); }),
  ghlRemoveFromWorkflow: vi.fn(async (c: string, w: string) => { ghl.removed.push(`${c}:${w}`); }),
}));

const mk = (id: string, role: string, name: string) => ({ user: { id, email: `${id}@bc.test`, name, role, totpEnabled: true }, twoFactorVerified: true });
const JOSE = mk("jose", "OWNER", "Jose Cortes");
const ALBERT = mk("albert", "OWNER", "Albert Assad");
const SUPER = mk("super", "SUPER_ADMIN", "Francis");
const VIEWER = mk("viewer", "VIEWER", "Viewer");
let joseExec: string;
let albertExec: string;

beforeEach(async () => {
  await resetDb();
  sent.list = []; ghl.added = []; ghl.removed = []; ghl.configured = true;
  process.env.GHL_NURTURE_WORKFLOW_ID = "wf_nurture";
  process.env.PORTAL_BASE_URL = "https://portal.test";
  process.env.AUTH_SECRET = "test-secret-test-secret-test-secret";
  for (const u of [JOSE, ALBERT, SUPER, VIEWER]) await db.user.create({ data: { id: u.user.id, email: u.user.email, name: u.user.name, role: u.user.role as never } });
  joseExec = (await db.executive.create({ data: { name: "Jose" } })).id;
  albertExec = (await db.executive.create({ data: { name: "Albert" } })).id;
  sessionRef.current = SUPER;
  await setLeadSettings({ ownerUserId: "jose", ownerExecutiveId: joseExec });
  sessionRef.current = JOSE;
});

describe("adding leads and finding duplicates", () => {
  it("needs a name and an email or phone, and never makes a duplicate of a lead or a client", async () => {
    expect((await addLead({ contactName: "", email: "a@x.com" })).ok).toBe(false);
    expect((await addLead({ contactName: "Maria" })).ok).toBe(false);
    expect((await addLead({ contactName: "Maria", phone: "123" })).ok).toBe(false);
    const first = await addLead({ contactName: "Maria Valle", companyName: "Valle Roofing", email: "Maria@Valle.com", phone: "(305) 555-0142" });
    expect(first.ok).toBe(true);
    const sameEmail = await addLead({ contactName: "Someone", email: "maria@valle.com" });
    expect(sameEmail).toEqual({ ok: false, error: "Already a lead: Valle Roofing." });
    expect((await addLead({ contactName: "Someone", phone: "305-555-0142" })).ok).toBe(false);
    await db.client.create({ data: { name: "Nathan", companyName: "ideal siding", email: "n@ideal.com", phone: "(786) 555-0199", status: "CURRENT" } });
    expect(await addLead({ contactName: "Nate", email: "N@ideal.com" })).toEqual({ ok: false, error: "Already a client: ideal siding." });
    expect((await addLead({ contactName: "Nate", phone: "+1 786 555 0199" })).ok).toBe(false);
  });

  it("gives the pipeline owner's commission by default, and all of it to the partner's executive for a partner's lead", async () => {
    await db.referralPartner.create({ data: { name: "Albert", executiveId: albertExec } });
    const partnerId = (await db.referralPartner.findFirstOrThrow()).id;
    const a = await createLeadRecord({ contactName: "Direct Lead", email: "d@x.com", source: "MANUAL" });
    const b = await createLeadRecord({ contactName: "Referred Lead", email: "r@x.com", source: "PARTNER", partnerId });
    if (!a.ok || !b.ok) throw new Error("not created");
    expect(a.lead.commissionShares).toEqual([{ executiveId: joseExec, ratePercent: 10 }]);
    expect(a.lead.stage).toBe("NEW_LEAD");
    expect(a.lead.ownerUserId).toBe("jose");
    expect(b.lead.commissionShares).toEqual([{ executiveId: albertExec, ratePercent: 10 }]);
    expect(b.lead.stage).toBe("PENDING_INTRO");
  });
});

describe("leads referred by a client", () => {
  it("records the client, tags the lead and emails the pipeline owner the details", async () => {
    const c = await db.client.create({ data: { name: "Pat Roe", companyName: "Acme Roofing LLC", email: "pat@acme.test", status: "CURRENT" } });
    const r = await addLead({ contactName: "Lee Fox", companyName: "Fox Gutters", email: "lee@fox.test", phone: "305-555-0101", website: "foxgutters.com", referredByClientId: c.id, note: "Pat says they need cleanup" });
    expect(r.ok).toBe(true);
    const lead = await db.lead.findFirstOrThrow({ where: { contactName: "Lee Fox" } });
    expect(lead).toMatchObject({ referredByClientId: c.id, source: "MANUAL", sourceTag: "Referred by client: Acme Roofing LLC", ownerUserId: "jose" });
    const mail = sent.list.filter((n) => n.kind === "lead_new");
    expect(mail).toHaveLength(1);
    expect(mail[0].to.email).toBe("jose@bc.test");
    expect(mail[0].email?.subject).toBe("New lead referred by Acme Roofing LLC: Fox Gutters (Lee Fox)");
    for (const bit of ["lee@fox.test", "305-555-0101", "https://foxgutters.com", "Acme Roofing LLC", "Pat says they need cleanup", `/leads/${lead.id}`]) expect(mail[0].email?.html).toContain(bit);
  });

  it("takes a typed referrer name, tags the lead with it and emails the owner", async () => {
    const r = await addLead({ contactName: "Ray Kim", email: "ray@kim.test", referredByName: "  Dana   Ortiz  ", note: "Met at the chamber event" });
    expect(r.ok).toBe(true);
    const lead = await db.lead.findFirstOrThrow({ where: { contactName: "Ray Kim" } });
    expect(lead).toMatchObject({ referredByClientId: null, source: "MANUAL", sourceTag: "Referred by: Dana Ortiz" });
    const mail = sent.list.filter((n) => n.kind === "lead_new");
    expect(mail).toHaveLength(1);
    expect(mail[0].email?.subject).toBe("New lead referred by Dana Ortiz: Ray Kim");
    expect(mail[0].email?.html).toContain("Met at the chamber event");
    const two = await addLead({ contactName: "Two", email: "two@x.test", referredByName: "Dana", referredByClientId: "x" });
    expect(two).toMatchObject({ ok: false });
  });

  it("emails the owner for a partner's lead, except a partner switched off for owner emails (Albert)", async () => {
    await addPartner({ name: "Dana Partner", executiveId: joseExec });
    await addPartner({ name: "Albert", executiveId: albertExec });
    const dana = await db.referralPartner.findFirstOrThrow({ where: { name: "Dana Partner" } });
    const albert = await db.referralPartner.findFirstOrThrow({ where: { name: "Albert" } });
    await addLead({ contactName: "From Dana", email: "d@x.test", partnerId: dana.id });
    expect(sent.list.filter((n) => n.kind === "lead_new")).toHaveLength(1);
    expect((await setPartnerNotifyOwner(albert.id, false)).ok).toBe(true);
    await addLead({ contactName: "From Albert", email: "a@x.test", partnerId: albert.id });
    expect(sent.list.filter((n) => n.kind === "lead_new")).toHaveLength(1);
    expect(await db.lead.count({ where: { contactName: "From Albert" } })).toBe(1);
    sessionRef.current = VIEWER;
    expect((await setPartnerNotifyOwner(albert.id, true)).ok).toBe(false);
  });

  it("can give the referrer commission on top of the owner's 10%, creating them as an executive if new", async () => {
    const r = await addLead({ contactName: "Fritz Bauer", email: "fritz@b.test", referredByName: "Joe Harrell", referrerCommission: { ratePercent: 10 } });
    expect(r.ok).toBe(true);
    const lead = await db.lead.findFirstOrThrow({ where: { contactName: "Fritz Bauer" } });
    const joe = await db.executive.findFirstOrThrow({ where: { name: "Joe Harrell" } });
    expect(lead.commissionShares).toEqual([{ executiveId: joseExec, ratePercent: 10 }, { executiveId: joe.id, ratePercent: 10 }]);
    expect(sent.list.find((n) => n.kind === "lead_new")?.email?.html).toContain("Joe Harrell, 10% if they become a client");
    // The same name again reuses the executive; a client referrer is paid under the contact's name.
    const c = await db.client.create({ data: { name: "Joe Harrell", companyName: "Harrell Roofing", email: "joe@h.test", status: "CURRENT" } });
    await addLead({ contactName: "Ann Cole", email: "ann@c.test", referredByClientId: c.id, referrerCommission: { ratePercent: 5 } });
    expect(await db.executive.count({ where: { name: "Joe Harrell" } })).toBe(1);
    const ann = await db.lead.findFirstOrThrow({ where: { contactName: "Ann Cole" } });
    expect(ann.commissionShares).toEqual([{ executiveId: joseExec, ratePercent: 10 }, { executiveId: joe.id, ratePercent: 5 }]);
  });

  it("refuses referrer commission with no referrer, too high a rate, or a total over 30%, and creates nobody", async () => {
    const before = await db.executive.count();
    expect(await addLead({ contactName: "A One", email: "a1@x.test", referrerCommission: { ratePercent: 10 } })).toMatchObject({ ok: false });
    expect(await addLead({ contactName: "A Two", email: "a2@x.test", referredByName: "Sam Roe", referrerCommission: { ratePercent: 45 } })).toMatchObject({ ok: false });
    expect(await addLead({ contactName: "A Three", email: "a3@x.test", referredByName: "Sam Roe", referrerCommission: { ratePercent: 25 } })).toMatchObject({ ok: false });
    expect(await db.executive.count()).toBe(before);
    expect(await db.lead.count({ where: { contactName: { startsWith: "A " } } })).toBe(0);
  });

  it("sends nothing for a lead staff found themselves, and refuses an unknown client or two referrers", async () => {
    await addLead({ contactName: "Solo Lead", email: "solo@x.test" });
    expect(sent.list.filter((n) => n.kind === "lead_new")).toHaveLength(0);
    const bad = await addLead({ contactName: "Ghost Ref", email: "g@x.test", referredByClientId: "nope" });
    expect(bad).toMatchObject({ ok: false });
    const c = await db.client.create({ data: { name: "Pat Roe", email: "pat@acme.test", status: "CURRENT" } });
    await addPartner({ name: "Albert", executiveId: albertExec });
    const partner = await db.referralPartner.findFirstOrThrow();
    const both = await addLead({ contactName: "Two Ref", email: "t@x.test", referredByClientId: c.id, partnerId: partner.id });
    expect(both).toMatchObject({ ok: false });
  });
});

describe("commission on bot leads", () => {
  const bot = async (id: string) => {
    const r = await ingestBotLeads([{ externalId: id, companyName: `Co ${id}`, email: `${id}@x.com`, phone: `305-555-01${id.padStart(2, "0")}`, state: "FL" }]);
    return (await db.lead.findUniqueOrThrow({ where: { id: r[0].leadId! } })).commissionShares;
  };
  it("follows the dropdown: owner by default, one person, or split", async () => {
    sessionRef.current = SUPER;
    expect(await bot("1")).toEqual([{ executiveId: joseExec, ratePercent: 10 }]);
    expect((await setLeadSettings({ ownerUserId: "jose", ownerExecutiveId: joseExec, botCommission: `exec:${albertExec}` })).ok).toBe(true);
    expect(await bot("2")).toEqual([{ executiveId: albertExec, ratePercent: 10 }]);
    expect((await setLeadSettings({ ownerUserId: "jose", ownerExecutiveId: joseExec, botCommission: `split:${joseExec},${albertExec}` })).ok).toBe(true);
    expect(await bot("3")).toEqual([{ executiveId: joseExec, ratePercent: 5 }, { executiveId: albertExec, ratePercent: 5 }]);
    // saving the owner without the dropdown keeps the choice
    await setLeadSettings({ ownerUserId: "jose", ownerExecutiveId: joseExec });
    expect(await bot("4")).toHaveLength(2);
  });
  it("refuses a choice that isn't a real executive", async () => {
    sessionRef.current = SUPER;
    expect((await setLeadSettings({ ownerUserId: "jose", ownerExecutiveId: joseExec, botCommission: "exec:nobody" })).ok).toBe(false);
    expect((await setLeadSettings({ ownerUserId: "jose", ownerExecutiveId: joseExec, botCommission: "junk" })).ok).toBe(false);
  });
});

describe("who can work the pipeline", () => {
  it("lets Jose and the Super Admin move leads; Albert and viewers can only look (Albert can add and note)", async () => {
    const id = ((await addLead({ contactName: "Maria", email: "m@x.com" })) as { leadId: string }).leadId;
    sessionRef.current = ALBERT;
    expect((await moveLeadStage(id, "DISCOVERY")).ok).toBe(false);
    expect((await updateLead(id, { contactName: "Maria", companyName: null, email: "m@x.com", phone: null, website: null, nextFollowUpOn: null, discountNote: null, shares: [] })).ok).toBe(false);
    expect((await addLeadNote(id, "Met at the chamber event")).ok).toBe(true);
    expect((await addLead({ contactName: "Albert's lead", email: "al@x.com" })).ok).toBe(true);
    sessionRef.current = VIEWER;
    expect((await addLeadNote(id, "x")).ok).toBe(false);
    expect((await addLead({ contactName: "No", email: "no@x.com" })).ok).toBe(false);
    sessionRef.current = SUPER;
    expect((await moveLeadStage(id, "DISCOVERY")).ok).toBe(true);
    sessionRef.current = JOSE;
    expect((await moveLeadStage(id, "PROPOSAL_SENT")).ok).toBe(true);
    expect((await db.lead.findUniqueOrThrow({ where: { id } })).stage).toBe("PROPOSAL_SENT");
  });
});

describe("adding someone new to a lead's commission", () => {
  const base = { companyName: null, phone: null, website: null, nextFollowUpOn: null, discountNote: null };
  it("creates the person by name, keeps the existing split, and refuses going over 30%", async () => {
    sessionRef.current = SUPER;
    const id = ((await addLead({ contactName: "Fritz", email: "f@x.com" })) as { leadId: string }).leadId;
    const edit = (newPeople: { name: string; ratePercent: number }[], shares = [{ executiveId: joseExec, ratePercent: 10 }]) => updateLead(id, { ...base, contactName: "Fritz", email: "f@x.com", shares, newPeople });
    expect((await edit([{ name: "Pat Newman", ratePercent: 25 }])).ok).toBe(false); // 35% total
    expect(await db.executive.count({ where: { name: "Pat Newman" } })).toBe(0);
    expect((await edit([{ name: "Pat Newman", ratePercent: 10 }])).ok).toBe(true);
    const pat = await db.executive.findFirstOrThrow({ where: { name: "Pat Newman" } });
    const lead = await db.lead.findUniqueOrThrow({ where: { id } });
    expect(lead.commissionShares).toEqual([{ executiveId: joseExec, ratePercent: 10 }, { executiveId: pat.id, ratePercent: 10 }]);
    // typing the same name again finds the person instead of making a second one
    expect((await edit([{ name: "pat newman", ratePercent: 5 }])).ok).toBe(true);
    expect(await db.executive.count({ where: { name: { equals: "Pat Newman", mode: "insensitive" } } })).toBe(1);
    expect((await edit([{ name: "", ratePercent: 5 }])).ok).toBe(false);
  });
  it("lets a new person be the only one paid, and two new people at once, creating nobody if the total is too high", async () => {
    sessionRef.current = SUPER;
    const id = ((await addLead({ contactName: "Fritz", email: "f@x.com" })) as { leadId: string }).leadId;
    const edit = (newPeople: { name: string; ratePercent: number }[]) => updateLead(id, { ...base, contactName: "Fritz", email: "f@x.com", shares: [], newPeople });
    expect((await edit([{ name: "Sam One", ratePercent: 20 }, { name: "Kim Two", ratePercent: 20 }])).ok).toBe(false);
    expect(await db.executive.count({ where: { name: { in: ["Sam One", "Kim Two"] } } })).toBe(0);
    expect((await edit([{ name: "Sam One", ratePercent: 10 }])).ok).toBe(true);
    const sam = await db.executive.findFirstOrThrow({ where: { name: "Sam One" } });
    expect((await db.lead.findUniqueOrThrow({ where: { id } })).commissionShares).toEqual([{ executiveId: sam.id, ratePercent: 10 }]);
    expect((await edit([{ name: "Sam One", ratePercent: 5 }, { name: "Kim Two", ratePercent: 5 }])).ok).toBe(true);
    expect(await db.executive.count({ where: { name: { in: ["Sam One", "Kim Two"] } } })).toBe(2);
  });
});

describe("stages", () => {
  it("records every move, needs a reason for Lost, and stamps when it was committed", async () => {
    const id = ((await addLead({ contactName: "Maria", email: "m@x.com" })) as { leadId: string }).leadId;
    expect(await moveLeadStage(id, "LOST")).toEqual({ ok: false, error: expect.stringMatching(/why/i) });
    expect((await moveLeadStage(id, "LOST", { reason: "Went with someone else" })).ok).toBe(true);
    expect((await db.lead.findUniqueOrThrow({ where: { id } })).lostReason).toBe("Went with someone else");
    expect(ghl.added).toEqual([]);
    expect((await moveLeadStage(id, "COMMITTED")).ok).toBe(true);
    const lead = await db.lead.findUniqueOrThrow({ where: { id }, include: { events: true } });
    expect(lead.lostReason).toBeNull();
    expect(lead.committedAt).not.toBeNull();
    expect(lead.events.filter((e) => e.kind === "STAGE")).toHaveLength(2);
  });

  it("signs a 'not now' lead up for the GHL follow-up, and takes them out when they are worked again", async () => {
    const id = ((await addLead({ contactName: "Maria", email: "m@x.com", phone: "305-555-0142" })) as { leadId: string }).leadId;
    const r = await moveLeadStage(id, "LOST", { reason: "Not now" });
    expect(r).toEqual({ ok: true, nurture: "enrolled" });
    expect(ghl.added).toEqual(["ghl_contact_1:wf_nurture"]);
    expect((await db.lead.findUniqueOrThrow({ where: { id } })).nurtureEnrolledAt).not.toBeNull();
    const back = await moveLeadStage(id, "DISCOVERY");
    expect(back).toEqual({ ok: true, nurture: "removed" });
    expect(ghl.removed).toEqual(["ghl_contact_1:wf_nurture"]);
    expect((await db.lead.findUniqueOrThrow({ where: { id } })).nurtureEnrolledAt).toBeNull();
    await moveLeadStage(id, "NURTURE");
    expect(ghl.added).toHaveLength(2);
  });

  it("still moves the lead when the nurture workflow isn't set up", async () => {
    delete process.env.GHL_NURTURE_WORKFLOW_ID;
    const id = ((await addLead({ contactName: "Maria", email: "m@x.com" })) as { leadId: string }).leadId;
    expect((await moveLeadStage(id, "NURTURE")).ok).toBe(true);
    expect(ghl.added).toEqual([]);
  });
});

describe("handing a committed lead to onboarding", () => {
  it("creates the client, sends the link, and sets the commission split on the client", async () => {
    await db.referralPartner.create({ data: { name: "Albert", executiveId: albertExec } });
    const partnerId = (await db.referralPartner.findFirstOrThrow()).id;
    const r = await createLeadRecord({ contactName: "Maria Valle", companyName: "Valle Roofing", email: "maria@valle.com", phone: "305-555-0142", source: "PARTNER", partnerId });
    if (!r.ok) throw new Error("x");
    const out = await convertLead(r.lead.id, null);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.warning).toBeUndefined();
    const client = await db.client.findUniqueOrThrow({ where: { id: out.clientId } });
    expect(client.companyName).toBe("Valle Roofing");
    expect(client.email).toBe("maria@valle.com");
    const shares = await db.commissionShare.findMany({ where: { clientId: client.id } });
    expect(shares.map((s) => [s.executiveId, s.rateBp])).toEqual([[albertExec, 1000]]);
    const lead = await db.lead.findUniqueOrThrow({ where: { id: r.lead.id } });
    expect(lead.convertedClientId).toBe(client.id);
    expect(lead.stage).toBe("COMMITTED");
    expect(sent.list.some((n) => n.to.email === "maria@valle.com")).toBe(true);
    expect((await convertLead(r.lead.id, null)).ok).toBe(false);
    expect((await moveLeadStage(r.lead.id, "LOST", { reason: "x" })).ok).toBe(false);
  });

  it("needs an email, refuses existing clients, and is for the pipeline owner only", async () => {
    const noEmail = await createLeadRecord({ contactName: "Phone Only", phone: "305-555-0100", source: "MANUAL" });
    if (!noEmail.ok) throw new Error("x");
    expect(await convertLead(noEmail.lead.id, null)).toEqual({ ok: false, error: expect.stringMatching(/email/i) });
    const ok = await createLeadRecord({ contactName: "Maria", email: "m@x.com", source: "MANUAL" });
    if (!ok.ok) throw new Error("x");
    sessionRef.current = ALBERT;
    expect((await convertLead(ok.lead.id, null)).ok).toBe(false);
    expect(await db.client.count()).toBe(0);
  });
});

describe("the lead-finder bot", () => {
  it("accepts leads with a mobile and an email, with or without a website, and rejects the rest", async () => {
    const fl = { state: "FL" };
    const res = await ingestBotLeads([
      { externalId: "1", companyName: "Valle Roofing", contactName: "Maria", email: "maria@valle.com", phone: "(305) 555-0142", phoneType: "mobile", website: "valleroofing.com", ...fl },
      { externalId: "2", companyName: "No Site Co", email: "owner@nosite.com", phone: "305-555-0143", ...fl },
      { externalId: "3", companyName: "No Phone", email: "x@y.com", ...fl },
      { externalId: "4", companyName: "No Email", phone: "305-555-0144", ...fl },
      { externalId: "5", companyName: "Landline Inc", email: "l@landline.com", phone: "305-555-0145", phoneType: "landline", ...fl },
      { externalId: "6", companyName: "Bad Site", email: "b@bad.com", phone: "305-555-0146", website: "not a site", ...fl },
      { externalId: "7", companyName: "Dup", email: "maria@valle.com", phone: "305-555-0150", ...fl },
    ]);
    expect(res.map((r) => r.status)).toEqual(["created", "created", "rejected", "rejected", "rejected", "rejected", "duplicate"]);
    expect(res[2].reason).toMatch(/mobile/i);
    expect(res[3].reason).toMatch(/email/i);
    expect(res[4].reason).toMatch(/landline/i);
    const leads = await db.lead.findMany({ orderBy: { createdAt: "asc" } });
    expect(leads).toHaveLength(2);
    expect(leads[0]).toMatchObject({ source: "BOT", website: "https://valleroofing.com", externalId: "1", sourceTag: "lead-finder", stage: "NEW_LEAD" });
    expect(leads[1].website).toBeNull();
    expect(sent.list.filter((n) => n.kind === "lead_new").map((n) => n.to.email)).toEqual(["jose@bc.test", "jose@bc.test"]);
  });

  it("skips a lead it already received, even with a different email", async () => {
    await ingestBotLeads([{ externalId: "9", companyName: "A", email: "a@a.com", phone: "305-555-0101", state: "FL" }]);
    const again = await ingestBotLeads([{ externalId: "9", companyName: "A", email: "other@a.com", phone: "305-555-0199", state: "FL" }]);
    expect(again[0].status).toBe("duplicate");
    expect(await db.lead.count()).toBe(1);
  });

  it("only takes leads in Florida or Georgia", async () => {
    const base = { companyName: "Co", phone: "305-555-0101" };
    const res = await ingestBotLeads([
      { ...base, externalId: "s1", email: "a@a.com", state: "Georgia" },
      { ...base, externalId: "s2", email: "b@b.com", phone: "305-555-0102", state: "TX" },
      { ...base, externalId: "s3", email: "c@c.com", phone: "305-555-0103" },
    ]);
    expect(res.map((r) => r.status)).toEqual(["created", "rejected", "rejected"]);
    const lead = await db.lead.findFirst({ where: { externalId: "s1" } });
    expect(lead?.state).toBe("GA");
  });

  it("rejects businesses under $200k a year, accepts unknown revenue", async () => {
    const base = { companyName: "Co", state: "FL" };
    const res = await ingestBotLeads([
      { ...base, externalId: "r1", email: "a@a.com", phone: "305-555-0101", estimatedAnnualRevenue: 150000 },
      { ...base, externalId: "r2", email: "b@b.com", phone: "305-555-0102", estimatedAnnualRevenue: "$250,000" },
      { ...base, externalId: "r3", email: "c@c.com", phone: "305-555-0103" },
      { ...base, externalId: "r4", email: "d@d.com", phone: "305-555-0104", estimatedAnnualRevenue: "lots" },
    ]);
    expect(res.map((r) => r.status)).toEqual(["rejected", "created", "created", "rejected"]);
    const r2 = await db.lead.findFirst({ where: { externalId: "r2" } });
    expect(r2?.estimatedRevenueCents).toBe(25_000_000);
    const r3 = await db.lead.findFirst({ where: { externalId: "r3" } });
    expect(r3?.estimatedRevenueCents).toBeNull();
  });
});

describe("rejected bot leads", () => {
  it("keeps what the bot sent with the reason, and updates the row when it sends it again", async () => {
    await ingestBotLeads([
      { externalId: "x1", companyName: "Texas Roofing", email: "t@t.com", phone: "305-555-0101", state: "TX", trade: "Roofing" },
      { externalId: "x2", companyName: "Small Co", email: "s@s.com", phone: "305-555-0102", state: "FL", estimatedAnnualRevenue: 90000 },
      { externalId: "x3", companyName: "Fine Co", email: "f@f.com", phone: "305-555-0103", state: "GA" },
    ]);
    const rows = await listRejectedLeads();
    expect(rows.map((r) => r.externalId).sort()).toEqual(["x1", "x2"]);
    const tx = rows.find((r) => r.externalId === "x1")!;
    expect(tx).toMatchObject({ companyName: "Texas Roofing", state: "TX", trade: "Roofing", attempts: 1 });
    expect(tx.reason).toMatch(/Florida|FL/);
    await ingestBotLeads([{ externalId: "x1", companyName: "Texas Roofing", email: "t@t.com", phone: "305-555-0101", state: "TX" }]);
    expect(await db.rejectedLead.count()).toBe(2);
    expect((await db.rejectedLead.findFirst({ where: { externalId: "x1" } }))?.attempts).toBe(2);
  });

  it("does not log duplicates, and viewers see them but can't add notes", async () => {
    await ingestBotLeads([{ externalId: "d1", companyName: "A", email: "a@a.com", phone: "305-555-0101", state: "FL" }]);
    await ingestBotLeads([{ externalId: "d1", companyName: "A", email: "a@a.com", phone: "305-555-0101", state: "FL" }]);
    expect(await db.rejectedLead.count()).toBe(0);
    await ingestBotLeads([{ externalId: "n1", companyName: "No Phone", email: "n@n.com", state: "FL" }]);
    const [row] = await listRejectedLeads();
    sessionRef.current = VIEWER;
    expect((await listRejectedLeads()).length).toBe(1);
    expect((await addRejectedNote(row.id, "hi")).ok).toBe(false);
    sessionRef.current = ALBERT;
    expect((await addRejectedNote(row.id, "  Call anyway, owner is a friend  ")).ok).toBe(true);
    expect((await addRejectedNote(row.id, "   ")).ok).toBe(false);
    const notes = await db.rejectedLeadNote.findMany();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ text: "Call anyway, owner is a friend", authorName: "Albert Assad" });
    expect((await deleteRejectedLead(row.id)).ok).toBe(true);
    expect(await db.rejectedLeadNote.count()).toBe(0);
  });
});

describe("referral partners and their links", () => {
  it("turns a partner's link into a lead credited to them, and ignores bad or switched-off links", async () => {
    sessionRef.current = SUPER;
    expect((await addPartner({ name: "Albert", executiveId: albertExec })).ok).toBe(true);
    expect((await addPartner({ name: "albert" })).ok).toBe(false);
    const p = await db.referralPartner.findFirstOrThrow();
    const token = referralUrl(p.id, "https://portal.test").split("/refer/")[1];
    expect((await partnerForToken(token))?.name).toBe("Albert");
    expect(await partnerForToken(`${p.id}.forged`)).toBeNull();
    expect(await submitReferral(token, { contactName: "Pat Smith", email: "pat@x.com", phone: "305-555-0177" })).toEqual({ ok: true });
    const lead = await db.lead.findFirstOrThrow();
    expect(lead).toMatchObject({ source: "PARTNER", partnerId: p.id, stage: "PENDING_INTRO", sourceTag: "Referral link: Albert" });
    // A known person looks the same to the sender: no way to learn who is already a client or lead.
    expect(await submitReferral(token, { contactName: "Pat Again", email: "pat@x.com" })).toEqual({ ok: true });
    expect(await db.lead.count()).toBe(1);
    expect((await submitReferral(token, { contactName: "No Contact" })).ok).toBe(false);
    expect((await submitReferral("bad.token", { contactName: "X", email: "x@x.com" })).ok).toBe(false);
    await db.referralPartner.update({ where: { id: p.id }, data: { active: false } });
    expect((await submitReferral(token, { contactName: "Late", email: "late@x.com" })).ok).toBe(false);
  });
});

describe("bulk email and the weekly update", () => {
  const ADDRESS = "100 Example Way, Miami, FL 33101";
  const tokenOf = (html: string) => /\/unsubscribe\/([^"]+)"/.exec(html)![1];

  it("emails every lead in the filter that has an email, once, and notes it on the lead", async () => {
    await saveOnboardingSettings({ ...(await getOnboardingSettings()), mailingAddress: ADDRESS });
    await createLeadRecord({ contactName: "Maria Valle", email: "m@x.com", source: "MANUAL" });
    await createLeadRecord({ contactName: "Phone Only", phone: "305-555-0188", source: "MANUAL" });
    await createLeadRecord({ contactName: "Pedro Ruiz", email: "p@x.com", source: "MANUAL", stage: "DISCOVERY" });
    sent.list = [];
    expect(await emailLeads({ stage: "NEW_LEAD" }, { subject: "", message: "" })).toEqual({ ok: false, error: expect.stringMatching(/subject/i) });
    const r = await emailLeads({ stage: "NEW_LEAD" }, { subject: "Quick hello", message: "We help small businesses with their books." });
    expect(r).toEqual({ ok: true, sent: 1, skipped: 0, total: 1 });
    expect(sent.list.map((n) => n.to.email)).toEqual(["m@x.com"]);
    expect(sent.list[0].email!.html).toContain("Hi Maria,");
    expect(sent.list[0].email!.html).toContain(ADDRESS);
    expect(sent.list[0].email!.html).toMatch(/<a href="[^"]+\/unsubscribe\/[^"]+">Unsubscribe<\/a>/);
    sessionRef.current = ALBERT;
    expect((await emailLeads({}, { subject: "x", message: "y" })).ok).toBe(false);
  });

  it("won't send bulk email until the company mailing address is set", async () => {
    await createLeadRecord({ contactName: "Maria Valle", email: "m@x.com", source: "MANUAL" });
    sent.list = [];
    expect(await emailLeads({}, { subject: "Hi", message: "Hello" })).toEqual({ ok: false, error: expect.stringMatching(/mailing address/i) });
    expect(sent.list).toHaveLength(0);
  });

  it("the unsubscribe link stops further bulk email to that lead, once, and leaves a note", async () => {
    await saveOnboardingSettings({ ...(await getOnboardingSettings()), mailingAddress: ADDRESS });
    const a = await createLeadRecord({ contactName: "Maria Valle", email: "m@x.com", source: "MANUAL" });
    await createLeadRecord({ contactName: "Pedro Ruiz", email: "p@x.com", source: "MANUAL" });
    if (!a.ok) throw new Error("x");
    sent.list = [];
    expect(await emailLeads({}, { subject: "Hi", message: "Hello" })).toMatchObject({ ok: true, sent: 2 });
    const token = tokenOf(sent.list.find((n) => n.to.email === "m@x.com")!.email!.html);
    expect(token).toBe(unsubscribeUrl(a.lead.id).split("/unsubscribe/")[1]);
    expect((await leadForUnsubscribeToken(token))?.email).toBe("m@x.com");

    expect(await unsubscribeLead(token)).toBe("done");
    expect(await unsubscribeLead(token)).toBe("already");
    expect((await db.lead.findUniqueOrThrow({ where: { id: a.lead.id } })).unsubscribedAt).not.toBeNull();
    expect(await db.leadEvent.count({ where: { leadId: a.lead.id, text: { contains: "Unsubscribed" } } })).toBe(1);

    sent.list = [];
    expect(await emailLeads({}, { subject: "Again", message: "Hello" })).toEqual({ ok: true, sent: 1, skipped: 1, total: 2 });
    expect(sent.list.map((n) => n.to.email)).toEqual(["p@x.com"]);
  });

  it("refuses a made-up or altered unsubscribe link", async () => {
    const a = await createLeadRecord({ contactName: "Maria Valle", email: "m@x.com", source: "MANUAL" });
    if (!a.ok) throw new Error("x");
    expect(await unsubscribeLead("nonsense")).toBe("invalid");
    expect(await unsubscribeLead(`${a.lead.id}.AAAA`)).toBe("invalid");
    expect(await leadForUnsubscribeToken(`${a.lead.id}.AAAA`)).toBeNull();
    expect((await db.lead.findUniqueOrThrow({ where: { id: a.lead.id } })).unsubscribedAt).toBeNull();
  });

  it("says so when every lead on the list has unsubscribed", async () => {
    await saveOnboardingSettings({ ...(await getOnboardingSettings()), mailingAddress: ADDRESS });
    const a = await createLeadRecord({ contactName: "Maria Valle", email: "m@x.com", source: "MANUAL" });
    if (!a.ok) throw new Error("x");
    await db.lead.update({ where: { id: a.lead.id }, data: { unsubscribedAt: new Date() } });
    expect(await emailLeads({}, { subject: "Hi", message: "Hello" })).toEqual({ ok: false, error: expect.stringMatching(/unsubscribed/i) });
  });

  it("builds the recap from the pipeline", async () => {
    const a = await createLeadRecord({ contactName: "Maria", companyName: "Valle Roofing", email: "m@x.com", source: "MANUAL" });
    const b = await createLeadRecord({ contactName: "Pedro", email: "p@x.com", source: "MANUAL" });
    if (!a.ok || !b.ok) throw new Error("x");
    await moveLeadStage(a.lead.id, "PROPOSAL_SENT");
    await addLeadNote(a.lead.id, "Wants 10% off");
    const w = await buildWeekly(new Date());
    expect(w.active).toEqual([{ name: "Valle Roofing (Maria)", stage: "proposal sent", note: "Wants 10% off" }]);
    expect(w.pending.map((x) => x.name)).toEqual(["Pedro"]);
  });
});

describe("emailing the weekly update", () => {
  it("sends it to every Owner and the Super Admin, each press fresh, and not to viewers", async () => {
    sessionRef.current = ALBERT;
    await addLead({ contactName: "Maria Valle", companyName: "Valle Roofing", email: "m@valle.com", phone: "305-555-0142" });
    const { emailWeeklyUpdate, weeklyUpdateHtml } = await import("@/leads/weekly");
    const r = await emailWeeklyUpdate();
    expect(r).toMatchObject({ ok: true, sent: 3, total: 3 });
    const mails = sent.list.filter((n) => n.kind === "leads_weekly");
    expect(mails.map((m) => m.to.email).sort()).toEqual(["albert@bc.test", "jose@bc.test", "super@bc.test"]);
    expect(mails[0].email?.subject).toMatch(/^Leads update:/);
    expect(mails[0].email?.html).toContain("Valle Roofing (Maria Valle)");
    await emailWeeklyUpdate();
    expect(new Set(sent.list.filter((n) => n.kind === "leads_weekly").map((n) => n.key)).size).toBe(6);
    sessionRef.current = VIEWER;
    expect(await emailWeeklyUpdate()).toMatchObject({ ok: false });
    expect(weeklyUpdateHtml("Leads update: x\n\n*Older pipeline*\n• <b>")).toContain("&lt;b&gt;");
  });
});

describe("Monday weekly email", () => {
  const MONDAY = new Date("2026-12-07T13:00:00Z"); // 8am Monday in New York
  const TUESDAY = new Date("2026-12-08T13:00:00Z");
  it("only sends on Monday, only when there was news, and never twice the same day", async () => {
    const { runWeeklyLeadsEmail } = await import("@/leads/weekly");
    const weekly = () => sent.list.filter((n) => n.kind === "leads_weekly");
    expect(await runWeeklyLeadsEmail(TUESDAY)).toEqual({ status: "not_monday" });
    expect(await runWeeklyLeadsEmail(MONDAY)).toEqual({ status: "no_update" });
    expect(weekly()).toHaveLength(0);
    await db.lead.create({ data: { contactName: "Maria", email: "m@valle.com", events: { create: { kind: "CREATED", createdAt: new Date("2026-12-04T15:00:00Z") } } } });
    expect(await runWeeklyLeadsEmail(MONDAY)).toMatchObject({ status: "sent", sent: 3, total: 3 });
    expect(weekly().map((n) => n.to.email).sort()).toEqual(["albert@bc.test", "jose@bc.test", "super@bc.test"]);
    await runWeeklyLeadsEmail(MONDAY);
    expect(weekly().length).toBe(6); // the mock records every call; the real notice log drops a repeated key
    expect(new Set(weekly().map((n) => n.key)).size).toBe(3);
  });
  it("stays quiet when the only activity is older than a week", async () => {
    const { runWeeklyLeadsEmail } = await import("@/leads/weekly");
    await db.lead.create({ data: { contactName: "Old", email: "o@o.com", events: { create: { kind: "CREATED", createdAt: new Date("2026-11-20T15:00:00Z") } } } });
    expect(await runWeeklyLeadsEmail(MONDAY)).toEqual({ status: "no_update" });
  });
});

describe("backfilling commission on existing leads", () => {
  const bare = (name: string, extra: Record<string, unknown> = {}) => db.lead.create({ data: { contactName: name, email: `${name.toLowerCase().replace(/\s/g, "")}@x.com`, ...extra } });

  it("gives open leads with no commission the current default, and leaves the rest alone", async () => {
    sessionRef.current = SUPER;
    await setLeadSettings({ ownerUserId: "jose", ownerExecutiveId: null });
    const partner = await db.referralPartner.create({ data: { name: "Albert", executiveId: albertExec } });
    const none = await bare("No Commission");
    const viaPartner = await bare("Partner Lead", { source: "PARTNER", partnerId: partner.id });
    const has = await bare("Has Split", { commissionShares: [{ executiveId: albertExec, ratePercent: 7 }] });
    const lost = await bare("Lost One", { stage: "LOST" });
    const client = await db.client.create({ data: { stripeCustomerId: "cus_x", stripeSubscriptionId: "sub_x", name: "C", email: "c@x.com" } as never });
    const converted = await bare("Converted", { convertedClientId: client.id });

    await setLeadSettings({ ownerUserId: "jose", ownerExecutiveId: joseExec });
    expect(await countLeadsNeedingCommission()).toBe(2);
    const r = await backfillLeadCommission();
    expect(r).toMatchObject({ ok: true, updated: 2 });

    const get = async (id: string) => (await db.lead.findUniqueOrThrow({ where: { id } })).commissionShares;
    expect(await get(none.id)).toEqual([{ executiveId: joseExec, ratePercent: 10 }]);
    expect(await get(viaPartner.id)).toEqual([{ executiveId: albertExec, ratePercent: 10 }]);
    expect(await get(has.id)).toEqual([{ executiveId: albertExec, ratePercent: 7 }]);
    expect(await get(lost.id)).toBeNull();
    expect(await get(converted.id)).toBeNull();
    expect(await db.leadEvent.count({ where: { leadId: none.id, kind: "EDITED" } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "lead_commission_backfilled" } })).toBe(1);

    // Running it again changes nothing.
    expect(await countLeadsNeedingCommission()).toBe(0);
    expect(await backfillLeadCommission()).toMatchObject({ ok: true, updated: 0 });
  });

  it("does nothing while the settings would still give nobody, and is Super Admin only", async () => {
    sessionRef.current = SUPER;
    await setLeadSettings({ ownerUserId: "jose", ownerExecutiveId: null });
    await bare("Still Nobody");
    expect(await countLeadsNeedingCommission()).toBe(0);
    await setLeadSettings({ ownerUserId: "jose", ownerExecutiveId: joseExec });
    sessionRef.current = JOSE;
    expect((await backfillLeadCommission()).ok).toBe(false);
    expect((await db.lead.findFirstOrThrow()).commissionShares).toBeNull();
  });
});
