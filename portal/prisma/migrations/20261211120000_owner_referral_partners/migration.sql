-- Albert and Jose (Owners) as referral partners, linked to their executive so a lead they refer pays them 10%.
-- Matches active executives whose name starts with Albert or Jose. Safe to run again: an existing partner is left alone.
INSERT INTO "ReferralPartner" ("id", "name", "executiveId", "active", "createdAt")
SELECT 'c' || md5(random()::text || clock_timestamp()::text || e."id"), e."name", e."id", true, CURRENT_TIMESTAMP
FROM "Executive" e
WHERE e."active" AND (e."name" ILIKE 'Albert%' OR e."name" ILIKE 'Jose%')
  AND NOT EXISTS (SELECT 1 FROM "ReferralPartner" p WHERE lower(p."name") = lower(e."name"));
