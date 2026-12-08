import { cleanEmail, cleanWebsite, phoneKey } from "../../src/leads/domain";
import type { IntakeLead, Prospect } from "./types";

/** Maps a prospect to an intake lead, or says why it is dropped. Only a missing email or phone drops one. */
export function toIntakeLead(p: Prospect, sourceTag: string): { lead: IntakeLead } | { drop: string } {
  const email = cleanEmail(p.email);
  if (!email) return { drop: "no email" };
  const phone = phoneKey(p.phone);
  if (!phone) return { drop: "no phone" };
  const website = cleanWebsite(p.website) ?? undefined;
  return {
    lead: {
      externalId: p.externalId,
      companyName: p.companyName,
      contactName: p.contactName?.trim() || p.companyName,
      email,
      phone,
      phoneType: p.phoneType,
      website,
      state: p.state,
      trade: p.trade,
      sourceTag,
    },
  };
}
