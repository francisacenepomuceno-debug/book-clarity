import { beforeEach, describe, expect, it, vi } from "vitest";
import { authenticator } from "otplib";
import { db } from "@/lib/db";
import { checkSmsCode, maskPhone, normalizePhone, sendLoginCode, sendSmsCode } from "@/auth/smsCode";
import { sendTextCodeAction, verifyTotpAction } from "@/auth/actions";
import { setUserPhone } from "@/users/account";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
const setCookie = vi.fn(async (_c: unknown) => {});
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current, setSessionCookie: (c: unknown) => setCookie(c), clearSessionCookie: async () => {} }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));

let uid = "";
let secret = "";
const sent: string[] = [];
const fakeSend = async (i: { text: string }) => { sent.push(i.text); };
const lastCode = () => sent[sent.length - 1].match(/(\d{6})/)![1];
const form = (code: string) => { const f = new FormData(); f.set("code", code); return f; };

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
  setCookie.mockClear();
  secret = authenticator.generateSecret();
  const u = await db.user.create({ data: { email: "jose@x.co", name: "Jose", role: "OWNER", totpSecret: secret, phone: "+13055550123" } });
  uid = u.id;
  sessionRef.current = { user: { id: u.id, email: u.email, name: u.name, role: "OWNER", totpEnabled: false }, twoFactorVerified: false };
});

describe("phone numbers", () => {
  it("normalizes US and international numbers; rejects junk", () => {
    expect(normalizePhone("(305) 555-0123")).toBe("+13055550123");
    expect(normalizePhone("1 305 555 0123")).toBe("+13055550123");
    expect(normalizePhone("+44 20 7946 0958")).toBe("+442079460958");
    expect(normalizePhone("12345")).toBeNull();
    expect(normalizePhone("")).toBeNull();
    expect(maskPhone("+13055550123")).toBe("•••• 0123");
  });
});

describe("text-message sign-in code", () => {
  it("a texted code works once, even on a first-ever sign-in with the authenticator not yet used", async () => {
    expect((await sendSmsCode(uid, fakeSend)).ok).toBe(true);
    expect(sent[0]).toContain("Book Clarity portal sign-in code");
    await expect(verifyTotpAction({}, form(lastCode()))).rejects.toThrow("REDIRECT:/");
    expect(setCookie).toHaveBeenCalledWith({ userId: uid, twoFactorVerified: true, sessionVersion: 0 });
    expect((await db.user.findUniqueOrThrow({ where: { id: uid } })).totpEnabled).toBe(false); // the app is still not set up
    expect(await checkSmsCode(uid, lastCode())).toBe(false); // single use
  });

  it("a stored code only checks out with the same AUTH_SECRET (a copy of the database isn't enough)", async () => {
    await sendSmsCode(uid, fakeSend);
    const code = lastCode();
    const real = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = "a-different-secret-0123456789abcdef0123";
    try {
      expect(await checkSmsCode(uid, code)).toBe(false);
    } finally {
      process.env.AUTH_SECRET = real;
    }
    expect(await checkSmsCode(uid, code)).toBe(true);
  });

  it("the authenticator app works when its key is stored encrypted", async () => {
    const { sealTotp } = await import("@/lib/secretBox");
    process.env.TOTP_ENCRYPTION_KEY = "an-example-encryption-key-0123456789abcdef";
    try {
      await db.user.update({ where: { id: uid }, data: { totpSecret: sealTotp(secret) } });
      expect((await db.user.findUniqueOrThrow({ where: { id: uid } })).totpSecret).not.toBe(secret);
      await expect(verifyTotpAction({}, form(authenticator.generate(secret)))).rejects.toThrow("REDIRECT:/");
    } finally {
      delete process.env.TOTP_ENCRYPTION_KEY;
    }
  });

  it("the authenticator app still works, and marks it in use", async () => {
    await expect(verifyTotpAction({}, form(authenticator.generate(secret)))).rejects.toThrow("REDIRECT:/");
    expect((await db.user.findUniqueOrThrow({ where: { id: uid } })).totpEnabled).toBe(true);
  });

  it("a wrong code is refused and counted; 5 wrong guesses burn the code", async () => {
    await sendSmsCode(uid, fakeSend);
    const right = lastCode();
    const wrong = right === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) expect(await checkSmsCode(uid, wrong)).toBe(false);
    expect(await checkSmsCode(uid, right)).toBe(false);
    expect((await verifyTotpAction({}, form("123456"))).error).toMatch(/didn't match|Too many/);
  });

  it("expired codes don't work, and codes are only stored hashed", async () => {
    await sendSmsCode(uid, fakeSend);
    const code = lastCode();
    expect(JSON.stringify(await db.loginCode.findMany())).not.toContain(code);
    await db.loginCode.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await checkSmsCode(uid, code)).toBe(false);
  });

  it("only the newest code works", async () => {
    await sendSmsCode(uid, fakeSend);
    const first = lastCode();
    await sendSmsCode(uid, fakeSend);
    const second = lastCode();
    if (first !== second) expect(await checkSmsCode(uid, first)).toBe(false);
    expect(await checkSmsCode(uid, second)).toBe(true);
  });

  it("limits texts to 3 per 15 minutes, and says so if there's no number or sending fails", async () => {
    for (let i = 0; i < 3; i++) expect((await sendSmsCode(uid, fakeSend)).ok).toBe(true);
    expect((await sendSmsCode(uid, fakeSend)).ok).toBe(false);
    await db.loginCode.deleteMany();
    const failing = await sendSmsCode(uid, async () => { throw new Error("GHL down"); });
    expect(failing.ok).toBe(false);
    expect(await db.loginCode.count()).toBe(0);
    // The real reason is kept on the Messages page (no code in it) so staff can read it without server logs.
    const logged = await db.notification.findFirstOrThrow({ where: { kind: "login_code_failed" } });
    expect(logged).toMatchObject({ status: "FAILED", channels: "sms", error: "GHL down" });
    expect(logged.bodyHtml).toBeNull();
    await db.user.update({ where: { id: uid }, data: { phone: null } });
    expect((await sendSmsCode(uid, fakeSend)).ok).toBe(false);
    expect(await sendTextCodeAction()).toMatchObject({ error: expect.stringMatching(/No mobile number/) });
  });

  it("only the Super Admin sets someone else's number", async () => {
    sessionRef.current = { user: { id: "boss", email: "b@x.co", name: "B", role: "SUPER_ADMIN", totpEnabled: true }, twoFactorVerified: true };
    expect(await setUserPhone(uid, "(786) 555-0100")).toEqual({ ok: true, phone: "+17865550100" });
    expect((await setUserPhone(uid, "nope")).ok).toBe(false);
    sessionRef.current = { user: { id: uid, email: "jose@x.co", name: "Jose", role: "OWNER", totpEnabled: true }, twoFactorVerified: true };
    expect(await setUserPhone(uid, "(786) 555-0199")).toEqual({ ok: false, error: "You don't have permission to do that." });
  });
});

describe("emailed sign-in code", () => {
  it("sends the code to the account's email, masked on screen, and it works once", async () => {
    const emailed: string[] = [];
    const r = await sendLoginCode(uid, "email", async (i) => { emailed.push(`${i.channel}:${i.email}:${i.code}`); });
    expect(r.ok && r.to.includes("•••@")).toBe(true);
    expect(emailed[0]).toMatch(/^email:.+:\d{6}$/);
    expect(await checkSmsCode(uid, emailed[0].split(":").pop()!)).toBe(true);
    expect(await checkSmsCode(uid, emailed[0].split(":").pop()!)).toBe(false);
  });

  it("accepts Philippine local numbers", () => {
    expect(normalizePhone("0917 123 4567")).toBe("+639171234567");
  });
});
