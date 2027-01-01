import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { driveConfigured, ensureFolder, receiptsFolderId, savedFolderUsable, uploadPdf } from "@/drive/google";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const calls: { url: string; init?: RequestInit }[] = [];
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });

beforeEach(() => {
  calls.length = 0;
  process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({ client_email: "bot@proj.iam.gserviceaccount.com", private_key: privateKey });
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON; delete process.env.GOOGLE_DRIVE_IMPERSONATE; });

function fakeGoogle(handlers: (url: string, init?: RequestInit) => Response) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.includes("oauth2.googleapis.com/token")) return json({ access_token: "tok", expires_in: 3600 });
    return handlers(url, init);
  }));
}

describe("Google Drive client", () => {
  it("is off without a key, and defaults to the Client Receipts folder", () => {
    delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    expect(driveConfigured()).toBe(false);
    expect(receiptsFolderId()).toBe("1mS55hR1FgEqE0jwk8ROGObRz4omPWKe-");
  });
  it("finds an existing folder instead of making a new one", async () => {
    fakeGoogle(() => json({ files: [{ id: "f1" }] }));
    expect(await ensureFolder("parent", "O'Brien & Co")).toBe("f1");
    const list = calls.find((c) => c.url.includes("/drive/v3/files?"))!;
    const sp = new URL(list.url).searchParams;
    expect(sp.get("q")).toContain("name = 'O\\'Brien & Co'");
    expect(sp.get("q")).toContain("'parent' in parents");
    expect(sp.get("supportsAllDrives")).toBe("true");
    expect(calls.some((c) => c.init?.method === "POST" && c.url.includes("/drive/v3/files"))).toBe(false);
  });
  it("creates the folder when it's missing, inside the parent", async () => {
    fakeGoogle((url, init) => (init?.method === "POST" ? json({ id: "new1" }) : json({ files: [] })));
    expect(await ensureFolder("parent", "Acme")).toBe("new1");
    const post = calls.find((c) => c.init?.method === "POST" && c.url.includes("/drive/v3/files"))!;
    expect(JSON.parse(post.init!.body as string)).toMatchObject({ name: "Acme", parents: ["parent"], mimeType: "application/vnd.google-apps.folder" });
  });
  it("uploads the PDF into the folder", async () => {
    fakeGoogle(() => json({ id: "file9" }));
    expect(await uploadPdf("folder1", "r.pdf", new Uint8Array([37, 80, 68, 70]))).toBe("file9");
    const up = calls.find((c) => c.url.includes("/upload/drive/v3/files"))!;
    expect((up.init!.headers as Record<string, string>)["content-type"]).toMatch(/^multipart\/related; boundary=/);
    expect(Buffer.from(up.init!.body as Buffer).toString("latin1")).toContain('"parents":["folder1"]');
  });
  it("reports Drive errors plainly", async () => {
    fakeGoogle(() => json({ error: { message: "File not found" } }, 404));
    await expect(ensureFolder("p", "x")).rejects.toThrow("Google Drive 404: File not found");
  });
  it("acts as a Workspace user when GOOGLE_DRIVE_IMPERSONATE is set, and not otherwise", async () => {
    const claims = () => {
      const t = calls.filter((c) => c.url.includes("oauth2.googleapis.com/token")).at(-1)!;
      const jwt = new URLSearchParams(t.init!.body as URLSearchParams).get("assertion")!;
      return JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());
    };
    fakeGoogle(() => json({ files: [{ id: "f1" }] }));
    process.env.GOOGLE_DRIVE_IMPERSONATE = " info@example.test ";
    await ensureFolder("parent", "As user");
    expect(claims()).toMatchObject({ sub: "info@example.test", iss: "bot@proj.iam.gserviceaccount.com" });
    // Switching it off gets a fresh token for the service account itself (the cached one was for the user).
    delete process.env.GOOGLE_DRIVE_IMPERSONATE;
    await ensureFolder("parent", "Plain");
    expect(claims().sub).toBeUndefined();
  });
  it("reuses a saved folder only if it is in the receipts drive and not in the bin", async () => {
    const files: Record<string, { driveId?: string; trashed?: boolean } | 404> = {
      root9: { driveId: "root9" },
      inDrive: { driveId: "root9", trashed: false },
      oldMyDrive: { trashed: false },
      binned: { driveId: "root9", trashed: true },
      gone: 404,
    };
    fakeGoogle((url) => {
      const id = decodeURIComponent(new URL(url).pathname.split("/").pop()!);
      const f = files[id];
      return f === 404 || f === undefined ? json({ error: { message: "File not found" } }, 404) : json(f);
    });
    expect(await savedFolderUsable("inDrive", "root9")).toBe(true);
    expect(await savedFolderUsable("oldMyDrive", "root9")).toBe(false);
    expect(await savedFolderUsable("binned", "root9")).toBe(false);
    expect(await savedFolderUsable("gone", "root9")).toBe(false);
  });
  it("searches every drive when looking for a client's folder", async () => {
    fakeGoogle(() => json({ files: [{ id: "f1" }] }));
    await ensureFolder("parent", "Acme");
    expect(new URL(calls.find((c) => c.url.includes("/drive/v3/files?"))!.url).searchParams.get("corpora")).toBe("allDrives");
  });
});
