import { describe, expect, it } from "vitest";
import { makePhoneLookup } from "../../bot/lead-finder/phoneType";

const env = { TWILIO_ACCOUNT_SID: "ACxxx", TWILIO_AUTH_TOKEN: "tok" };
const json = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("makePhoneLookup", () => {
  it("is null when Twilio is not configured", () => {
    expect(makePhoneLookup({})).toBeNull();
    expect(makePhoneLookup({ TWILIO_ACCOUNT_SID: "ACxxx" })).toBeNull();
  });
  it("returns the line type Twilio reports", async () => {
    const lookup = makePhoneLookup(env, json({ line_type_intelligence: { type: "mobile" } }))!;
    expect(await lookup("9045550100")).toBe("mobile");
  });
  it("asks Twilio for the +1 number with Basic auth", async () => {
    let seen: { url: string; auth?: string } = { url: "" };
    const fn = (async (url: string, init?: RequestInit) => {
      seen = { url, auth: (init?.headers as Record<string, string>).Authorization };
      return new Response(JSON.stringify({ line_type_intelligence: { type: "landline" } }));
    }) as unknown as typeof fetch;
    await makePhoneLookup(env, fn)!("9045550100");
    expect(seen.url).toBe("https://lookups.twilio.com/v2/PhoneNumbers/+19045550100?Fields=line_type_intelligence");
    expect(seen.auth).toBe(`Basic ${Buffer.from("ACxxx:tok").toString("base64")}`);
  });
  it("returns undefined on a 500 or a network error", async () => {
    expect(await makePhoneLookup(env, json({}, 500))!("9045550100")).toBeUndefined();
    const boom = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
    expect(await makePhoneLookup(env, boom)!("9045550100")).toBeUndefined();
  });
  it("maps Twilio's VoIP and toll-free names to the ones the portal rejects", async () => {
    expect(await makePhoneLookup(env, json({ line_type_intelligence: { type: "nonFixedVoip" } }))!("9045550100")).toBe("voip");
    expect(await makePhoneLookup(env, json({ line_type_intelligence: { type: "fixedVoip" } }))!("9045550100")).toBe("voip");
    expect(await makePhoneLookup(env, json({ line_type_intelligence: { type: "tollFree" } }))!("9045550100")).toBe("tollfree");
  });
});
