import type { Prospect } from "./types";

export const DEFAULT_CITIES: Record<"FL" | "GA", string[]> = {
  FL: ["Jacksonville", "Miami", "Tampa", "Orlando", "St. Petersburg", "Fort Lauderdale", "Tallahassee", "Cape Coral", "Gainesville", "Pensacola"],
  GA: ["Atlanta", "Savannah", "Augusta", "Columbus", "Macon", "Athens", "Roswell", "Albany", "Marietta", "Valdosta"],
};

const URL_ = "https://places.googleapis.com/v1/places:searchText";
const FIELDS = "places.id,places.displayName,places.nationalPhoneNumber,places.websiteUri,nextPageToken";

type Place = { id: string; displayName?: { text?: string }; nationalPhoneNumber?: string; websiteUri?: string };

/** Finds businesses of one trade in one state through the Google Places text search, city by city, up to `limit` places. */
export async function discover(
  opts: { trade: string; state: "FL" | "GA"; cities: string[]; limit: number; apiKey: string },
  fetchFn: typeof fetch = fetch,
): Promise<Prospect[]> {
  const out = new Map<string, Prospect>();
  for (const city of opts.cities) {
    let pageToken: string | undefined;
    do {
      const res = await fetchFn(URL_, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Goog-Api-Key": opts.apiKey, "X-Goog-FieldMask": FIELDS },
        body: JSON.stringify({ textQuery: `${opts.trade} in ${city}, ${opts.state}`, ...(pageToken ? { pageToken } : {}) }),
      });
      if (!res.ok) throw new Error(`Google Places search failed (${res.status})`);
      const data = (await res.json()) as { places?: Place[]; nextPageToken?: string };
      for (const p of data.places ?? []) {
        const externalId = `places:${p.id}`;
        if (out.has(externalId)) continue;
        out.set(externalId, { externalId, companyName: p.displayName?.text ?? "", phone: p.nationalPhoneNumber, website: p.websiteUri, state: opts.state, trade: opts.trade });
        if (out.size >= opts.limit) return [...out.values()];
      }
      pageToken = data.nextPageToken;
    } while (pageToken);
  }
  return [...out.values()];
}
