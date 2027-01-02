import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Authenticator keys are stored encrypted (AES-256-GCM) when TOTP_ENCRYPTION_KEY is set, so a copy of the database
 * alone can't produce valid sign-in codes. Stored form: "enc1:" + base64(iv 12 bytes | tag 16 bytes | ciphertext).
 * Anything not starting with "enc1:" is a plain key from before this existed and still works, so switching the key on
 * locks nobody out; the daily job then encrypts the plain ones.
 */
const PREFIX = "enc1:";

const encryptionKey = (): Buffer | null => {
  const k = (process.env.TOTP_ENCRYPTION_KEY ?? "").trim();
  return k.length >= 32 ? createHash("sha256").update(k).digest() : null;
};

export const totpEncryptionEnabled = () => encryptionKey() !== null;
export const isSealed = (stored: string) => stored.startsWith(PREFIX);

/** Encrypts a key for storage; with no TOTP_ENCRYPTION_KEY it stays plain, exactly as before. */
export function sealTotp(plain: string): string {
  const key = encryptionKey();
  if (!key) return plain;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

/**
 * The usable key, or null when there is none or it can't be read (encrypted but the key is missing or changed). A
 * null just means the authenticator doesn't work for that person: a texted or emailed code still does, and the
 * Super Admin's "New password" makes a fresh key.
 */
export function openTotp(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (!isSealed(stored)) return stored;
  const key = encryptionKey();
  if (!key) return null;
  try {
    const raw = Buffer.from(stored.slice(PREFIX.length), "base64");
    const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}
