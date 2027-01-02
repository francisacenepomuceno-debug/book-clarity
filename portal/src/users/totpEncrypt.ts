import { db } from "@/lib/db";
import { isSealed, sealTotp, totpEncryptionEnabled } from "@/lib/secretBox";

/** Encrypts authenticator keys still stored as plain text (only when TOTP_ENCRYPTION_KEY is set). Safe to repeat. */
export async function encryptExistingTotpSecrets(): Promise<number> {
  if (!totpEncryptionEnabled()) return 0;
  const users = await db.user.findMany({ where: { totpSecret: { not: null } }, select: { id: true, totpSecret: true } });
  let n = 0;
  for (const u of users) {
    if (!u.totpSecret || isSealed(u.totpSecret)) continue;
    // Only if nobody changed it meanwhile, so a key made a moment ago is never overwritten with an old copy.
    const r = await db.user.updateMany({ where: { id: u.id, totpSecret: u.totpSecret }, data: { totpSecret: sealTotp(u.totpSecret) } });
    n += r.count;
  }
  return n;
}
