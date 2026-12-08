type Env = Record<string, string | undefined>;

/** Twilio names VoIP "fixedVoip"/"nonFixedVoip" and toll-free "tollFree"; the portal rejects "voip" and "tollfree". */
const normalize = (t?: string) => (!t ? undefined : /voip/i.test(t) ? "voip" : /^toll_?free$/i.test(t) ? "tollfree" : t);

/** Looks up a US number's line type ("mobile", "landline", "voip") through Twilio. Null unless Twilio credentials are set. */
export function makePhoneLookup(env: Env, fetchFn: typeof fetch = fetch): ((phone10: string) => Promise<string | undefined>) | null {
  const sid = env.TWILIO_ACCOUNT_SID;
  const token = env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) return null;
  const auth = `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`;
  return async (phone10) => {
    try {
      const res = await fetchFn(`https://lookups.twilio.com/v2/PhoneNumbers/+1${phone10}?Fields=line_type_intelligence`, { headers: { Authorization: auth } });
      if (!res.ok) return undefined;
      const data = (await res.json()) as { line_type_intelligence?: { type?: string } };
      return normalize(data.line_type_intelligence?.type);
    } catch {
      return undefined;
    }
  };
}
