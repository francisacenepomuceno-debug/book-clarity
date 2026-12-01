import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { addClientNote, deleteClientNote, listClientNotes } from "@/clients/notes";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const as = (role: string, name = "Francis") => (sessionRef.current = { user: { id: "u1", email: "u@x.co", name, role, totpEnabled: true }, twoFactorVerified: true });

let clientId = "";
beforeEach(async () => {
  await resetDb();
  await db.user.create({ data: { id: "u1", email: "u@x.co", name: "Francis", role: "OWNER" } });
  clientId = (await db.client.create({ data: { name: "Steve Walker", companyName: "Colorado Roofing" } })).id;
  as("OWNER");
});

describe("client notes", () => {
  it("an Owner adds a note (kept line for line, newest first, with who wrote it) and can remove it", async () => {
    expect(await addClientNote(clientId, "  ")).toEqual({ ok: false, error: "Write the note first." });
    expect((await addClientNote(clientId, "Promo $500/month Nov 1, 2026 to Apr 30, 2027.\nMay 1, 2027: $700.")).ok).toBe(true);
    await addClientNote(clientId, "Second note");
    const notes = await listClientNotes(clientId);
    expect(notes.map((n) => n.body)).toEqual(["Second note", "Promo $500/month Nov 1, 2026 to Apr 30, 2027.\nMay 1, 2027: $700."]);
    expect(notes[0].authorName).toBe("Francis");
    expect((await deleteClientNote(notes[0].id)).ok).toBe(true);
    expect(await listClientNotes(clientId)).toHaveLength(1);
    expect(await db.auditLog.count({ where: { action: { in: ["client_note_added", "client_note_removed"] } } })).toBe(3);
  });

  it("refuses an unknown client, too-long text, and anyone who isn't an Owner or Super Admin", async () => {
    expect((await addClientNote("nope", "x")).ok).toBe(false);
    expect((await addClientNote(clientId, "x".repeat(4001))).ok).toBe(false);
    as("ADMIN");
    expect((await addClientNote(clientId, "x")).ok).toBe(false);
    expect((await deleteClientNote("whatever")).ok).toBe(false);
  });
});
