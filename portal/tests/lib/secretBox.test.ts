import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authenticator } from "otplib";
import { db } from "@/lib/db";
import { isSealed, openTotp, sealTotp, totpEncryptionEnabled } from "@/lib/secretBox";
import { encryptExistingTotpSecrets } from "@/users/totpEncrypt";
import { provisionUser } from "@/users/provision";
import { resetDb } from "../helpers/db";

const KEY = "an-example-encryption-key-0123456789abcdef";
const saved = process.env.TOTP_ENCRYPTION_KEY;
afterEach(() => { if (saved === undefined) delete process.env.TOTP_ENCRYPTION_KEY; else process.env.TOTP_ENCRYPTION_KEY = saved; });

describe("authenticator key encryption", () => {
  it("with no key set, keys stay plain and read back unchanged", () => {
    delete process.env.TOTP_ENCRYPTION_KEY;
    expect(totpEncryptionEnabled()).toBe(false);
    expect(sealTotp("ABCDEF")).toBe("ABCDEF");
    expect(openTotp("ABCDEF")).toBe("ABCDEF");
    expect(openTotp(null)).toBeNull();
  });

  it("with a key set, a key is stored encrypted and opens back to the original", () => {
    process.env.TOTP_ENCRYPTION_KEY = KEY;
    const s = sealTotp("JBSWY3DPEHPK3PXP");
    expect(isSealed(s)).toBe(true);
    expect(s).not.toContain("JBSWY3DPEHPK3PXP");
    expect(openTotp(s)).toBe("JBSWY3DPEHPK3PXP");
    expect(sealTotp("JBSWY3DPEHPK3PXP")).not.toBe(s); // fresh nonce each time
  });

  it("plain keys saved before the key was set still work", () => {
    process.env.TOTP_ENCRYPTION_KEY = KEY;
    expect(openTotp("JBSWY3DPEHPK3PXP")).toBe("JBSWY3DPEHPK3PXP");
  });

  it("a lost, changed or too-short key gives null (not a crash), and tampering is caught", () => {
    process.env.TOTP_ENCRYPTION_KEY = KEY;
    const s = sealTotp("JBSWY3DPEHPK3PXP");
    process.env.TOTP_ENCRYPTION_KEY = "a-different-example-key-0123456789abcdef";
    expect(openTotp(s)).toBeNull();
    delete process.env.TOTP_ENCRYPTION_KEY;
    expect(openTotp(s)).toBeNull();
    process.env.TOTP_ENCRYPTION_KEY = "short";
    expect(totpEncryptionEnabled()).toBe(false);
    process.env.TOTP_ENCRYPTION_KEY = KEY;
    const bytes = Buffer.from(s.slice(5), "base64");
    bytes[bytes.length - 1] ^= 1;
    expect(openTotp("enc1:" + bytes.toString("base64"))).toBeNull();
  });
});

describe("keys in the database", () => {
  beforeEach(resetDb);

  it("a new person's key is stored encrypted but the Super Admin still sees the real key, and it makes valid codes", async () => {
    process.env.TOTP_ENCRYPTION_KEY = KEY;
    const r = await provisionUser({ email: "new@x.co", name: "New", role: "OWNER" }, {});
    const row = await db.user.findUniqueOrThrow({ where: { email: "new@x.co" } });
    expect(isSealed(row.totpSecret!)).toBe(true);
    expect(row.totpSecret).not.toBe(r.totpSecret);
    expect(openTotp(row.totpSecret)).toBe(r.totpSecret);
    expect(authenticator.check(authenticator.generate(r.totpSecret!), openTotp(row.totpSecret)!)).toBe(true);
  });

  it("the daily conversion encrypts plain keys once, leaves encrypted ones, and does nothing without a key", async () => {
    delete process.env.TOTP_ENCRYPTION_KEY;
    await db.user.create({ data: { email: "a@x.co", name: "A", role: "OWNER", totpSecret: "PLAINKEYA" } });
    await db.user.create({ data: { email: "b@x.co", name: "B", role: "ADMIN" } });
    expect(await encryptExistingTotpSecrets()).toBe(0);
    process.env.TOTP_ENCRYPTION_KEY = KEY;
    expect(await encryptExistingTotpSecrets()).toBe(1);
    const a = await db.user.findUniqueOrThrow({ where: { email: "a@x.co" } });
    expect(isSealed(a.totpSecret!)).toBe(true);
    expect(openTotp(a.totpSecret)).toBe("PLAINKEYA");
    expect((await db.user.findUniqueOrThrow({ where: { email: "b@x.co" } })).totpSecret).toBeNull();
    expect(await encryptExistingTotpSecrets()).toBe(0);
  });
});
