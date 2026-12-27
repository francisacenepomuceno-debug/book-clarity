import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { hashPassword } from "@/auth/password";
import { resetDb } from "../helpers/db";

const ipRef: { current: string | null } = { current: "1.1.1.1" };
vi.mock("next/headers", () => ({ headers: async () => ({ get: (k: string) => (k === "x-real-ip" ? ipRef.current : null) }) }));
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => null, setSessionCookie: async () => {}, clearSessionCookie: async () => {} }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));

const form = (email: string, pw: string) => { const f = new FormData(); f.set("email", email); f.set("password", pw); return f; };
const RIGHT = "right-password-123";
const WRONG = "Email or password is incorrect.";
let login: typeof import("@/auth/actions").loginAction;

beforeEach(async () => {
  await resetDb();
  ipRef.current = "1.1.1.1";
  login = (await import("@/auth/actions")).loginAction;
  await db.user.create({ data: { email: "jose@bc.test", name: "Jose", role: "OWNER", passwordHash: await hashPassword(RIGHT) } });
  await db.user.create({ data: { email: "albert@bc.test", name: "Albert", role: "OWNER", passwordHash: await hashPassword(RIGHT) } });
});

describe("sign-in rate limiting", () => {
  it("a stranger failing for someone's email locks out only their own connection, not that person", async () => {
    for (let i = 0; i < 5; i++) expect((await login({}, form("jose@bc.test", "nope"))).error).toBe(WRONG);
    expect((await login({}, form("jose@bc.test", RIGHT))).error).toMatch(/Too many attempts/);
    // Jose, from his own connection, signs in fine.
    ipRef.current = "2.2.2.2";
    await expect(login({}, form("jose@bc.test", RIGHT))).rejects.toThrow("REDIRECT:/login/2fa");
  });

  it("one connection trying many emails is stopped after 20 failures in total", async () => {
    for (let i = 0; i < 20; i++) expect((await login({}, form(`nobody${i}@bc.test`, "nope"))).error).toBe(WRONG);
    // Even a real account with the right password is refused from that connection now.
    expect((await login({}, form("albert@bc.test", RIGHT))).error).toMatch(/Too many attempts/);
    ipRef.current = "3.3.3.3";
    await expect(login({}, form("albert@bc.test", RIGHT))).rejects.toThrow("REDIRECT:/login/2fa");
  });

  it("many connections hammering one email are stopped after 30 failures in total", async () => {
    for (let i = 0; i < 30; i++) {
      ipRef.current = `10.0.${Math.floor(i / 3)}.${i % 3}`;
      expect((await login({}, form("jose@bc.test", "nope"))).error).toBe(WRONG);
    }
    ipRef.current = "9.9.9.9";
    expect((await login({}, form("jose@bc.test", RIGHT))).error).toMatch(/Too many attempts/);
  });

  it("a correct sign-in clears that person's failures from that place, so typos never add up", async () => {
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 4; i++) await login({}, form("jose@bc.test", "nope"));
      await expect(login({}, form("jose@bc.test", RIGHT))).rejects.toThrow("REDIRECT:/login/2fa");
    }
  });

  it("failures older than 15 minutes stop counting", async () => {
    for (let i = 0; i < 5; i++) await login({}, form("jose@bc.test", "nope"));
    await db.loginAttempt.updateMany({ data: { at: new Date(Date.now() - 16 * 60_000) } });
    await expect(login({}, form("jose@bc.test", RIGHT))).rejects.toThrow("REDIRECT:/login/2fa");
  });

  it("a blocked attempt writes nothing, so hammering the page cannot fill the audit log", async () => {
    for (let i = 0; i < 5; i++) await login({}, form("jose@bc.test", "nope"));
    const audit = await db.auditLog.count();
    const attempts = await db.loginAttempt.count();
    for (let i = 0; i < 25; i++) await login({}, form("jose@bc.test", "nope"));
    expect(await db.auditLog.count()).toBe(audit);
    expect(await db.loginAttempt.count()).toBe(attempts);
  });

  it("with no address available (tests, scripts) it still limits per person", async () => {
    ipRef.current = null;
    for (let i = 0; i < 5; i++) await login({}, form("jose@bc.test", "nope"));
    expect((await login({}, form("jose@bc.test", RIGHT))).error).toMatch(/Too many attempts/);
  });
});
