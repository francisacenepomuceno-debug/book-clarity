import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { isPreviewDeployment, previewBlocksMessages, shouldRunMigrations } from "@/lib/deployEnv";
import { sendNotice } from "@/notify/send";
import { resetDb } from "../helpers/db";

const ghl = vi.hoisted(() => ({ upsert: vi.fn(), send: vi.fn() }));
vi.mock("@/ghl/client", () => ({ ghlConfigured: () => true, ghlUpsertContact: ghl.upsert, ghlSendMessage: ghl.send, ghlEnsureContactEmail: vi.fn(), GhlError: class extends Error {} }));

afterEach(() => vi.unstubAllEnvs());

describe("deploy environment", () => {
  it("migrates in production and on a laptop, never in a preview unless it has its own database", () => {
    expect(shouldRunMigrations({ VERCEL_ENV: "production" })).toBe(true);
    expect(shouldRunMigrations({})).toBe(true);
    expect(shouldRunMigrations({ VERCEL_ENV: "development" })).toBe(true);
    expect(shouldRunMigrations({ VERCEL_ENV: "preview" })).toBe(false);
    expect(shouldRunMigrations({ VERCEL_ENV: "preview", MIGRATE_PREVIEW: "1" })).toBe(true);
    expect(shouldRunMigrations({ VERCEL_ENV: "preview", MIGRATE_PREVIEW: "0" })).toBe(false);
  });

  it("blocks messages only on a preview, unless explicitly allowed", () => {
    expect(isPreviewDeployment({ VERCEL_ENV: "preview" })).toBe(true);
    expect(previewBlocksMessages({ VERCEL_ENV: "production" })).toBe(false);
    expect(previewBlocksMessages({})).toBe(false);
    expect(previewBlocksMessages({ VERCEL_ENV: "preview" })).toBe(true);
    expect(previewBlocksMessages({ VERCEL_ENV: "preview", ALLOW_PREVIEW_MESSAGES: "1" })).toBe(false);
  });
});

describe("sending from a preview", () => {
  const msg = (key: string, staff = false) => ({ key, kind: "t", to: { name: "Pat", email: "pat@x.co" }, email: { subject: "s", html: "<p>h</p>" }, ...(staff ? { staff: true } : {}) });

  it("sends nothing, staff alerts included, and leaves no log row that would use up the key on the live site", async () => {
    await resetDb();
    ghl.upsert.mockReset().mockResolvedValue("ct");
    ghl.send.mockReset().mockResolvedValue("m");
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(await sendNotice(msg("k1"))).toBe("SKIPPED");
    expect(await sendNotice(msg("k2", true))).toBe("SKIPPED");
    expect(ghl.send).not.toHaveBeenCalled();
    expect(await db.notification.count()).toBe(0);

    // The live site can still send the same notice afterwards.
    vi.stubEnv("VERCEL_ENV", "production");
    expect(await sendNotice(msg("k1"))).toBe("SENT");
  });
});
