import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { verifyPassword } from "@/auth/password";
import { resendInvite } from "@/users/invite";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const sent = vi.hoisted(() => ({ list: [] as { key: string; to: { email?: string | null }; email?: { subject: string; html: string } }[] }));
vi.mock("@/notify/send", () => ({ sendNotice: vi.fn(async (n: (typeof sent.list)[number]) => { sent.list.push(n); return "SENT"; }) }));

const mk = (id: string, role: string) => ({ user: { id, email: `${id}@bc.test`, name: id, role, totpEnabled: true }, twoFactorVerified: true });

beforeEach(async () => {
  await resetDb();
  sent.list = [];
  process.env.PORTAL_BASE_URL = "https://portal.test";
  for (const [id, role] of [["super", "SUPER_ADMIN"], ["alex", "ADMIN"], ["jose", "OWNER"]]) await db.user.create({ data: { id, email: `${id}@bc.test`, name: id, role: role as never, passwordHash: "old" } });
  sessionRef.current = mk("super", "SUPER_ADMIN");
});

describe("resendInvite", () => {
  it("resets the password, emails the new one, and works again on a second press", async () => {
    const r = await resendInvite("alex");
    expect(r).toMatchObject({ ok: true, email: "SENT" });
    if (!r.ok) return;
    const u = await db.user.findUniqueOrThrow({ where: { id: "alex" } });
    expect(await verifyPassword(r.created.password, u.passwordHash!)).toBe(true);
    expect(sent.list).toHaveLength(1);
    expect(sent.list[0].to.email).toBe("alex@bc.test");
    expect(sent.list[0].email?.html).toContain(r.created.password);
    expect(sent.list[0].email?.html).toContain("https://portal.test/login");
    await resendInvite("alex");
    expect(new Set(sent.list.map((n) => n.key)).size).toBe(2);
  });
  it("is Super Admin only and never for yourself", async () => {
    expect(await resendInvite("super")).toMatchObject({ ok: false });
    expect(await resendInvite("nobody")).toMatchObject({ ok: false, error: "User not found." });
    sessionRef.current = mk("jose", "OWNER");
    expect(await resendInvite("alex")).toMatchObject({ ok: false, error: expect.stringMatching(/permission/) });
    expect(sent.list).toHaveLength(0);
  });
});
