# Affiliate program (design)

## Intent
Joe Harrell is an Affiliate, not a commission partner. Every affiliate earns 10% of a referred client's monthly package payment for up to 12 months, never on the onboarding fee, only on direct (non-ACE) clients, and only while the client is paying. If the client cancels, commission stops. Joe must send a W-9 (for a 1099) once Fritz becomes a client.

## Goals
- A commission person has a type: Partner (today's behaviour) or Affiliate.
- The portal enforces the affiliate rules so nobody has to remember them.
- W-9 status is tracked per affiliate and visible where commission is managed.

## Non-goals
- No affiliate sign-up page, agreement or portal login (approach C, not chosen).
- No change to how payments become commission (the engine already pays on package amounts only, 12 paid months for direct clients, nothing for cancelled or paused clients).
- No payout or 1099 filing automation (payout ideas are parked); no executive approval step (parked).

## Anti-goals
- An affiliate silently earning on an ACE client, or at a rate other than 10%.

## Approaches considered
A. Label only: cheap, but rules left to memory. B. Type plus enforcement: chosen. C. B plus an Affiliates page and agreement: more than asked.
Chosen: B (user, 2026-12-11).

## Decisions (user)
- Affiliates: 10% for 12 months, direct clients only, onboarding fee excluded, stops on cancel.
- Affiliates never earn from ACE clients.
- W-9 required from Joe if Fritz proceeds.

## Design (my calls unless stated)
1. **Data:** `Executive.kind` (PARTNER default, AFFILIATE), `w9Status` (NOT_REQUESTED default, REQUESTED, RECEIVED) and `w9At` date. Migration sets Joe Harrell to AFFILIATE; all others stay PARTNER.
2. **Enforcement** in `setClientCommission` (every split goes through it: commission page, lead conversion, imports):
   - an affiliate's rate must be exactly 10% (refused with a clear message otherwise);
   - an affiliate can't be put on an ACE client (refused);
   - lead edits (commission people on a lead) apply the same 10% rule at save, and the ACE rule is applied at conversion (the affiliate share is skipped with a message if the lead becomes an ACE client).
3. **Existing client turns ACE:** when a client with an affiliate share becomes ACE, the affiliate share is dropped in a new split version and audited (`affiliate_removed_ace`).
4. **Commission page:** executive list shows a type badge and W-9 status with a Super Admin/Owner control to change the W-9 status (Not requested / Requested / Received + date). Adding a person by name keeps defaulting to Partner; changing type is done on the executive row.
5. **W-9 warning:** an affiliate's statement and the commission page show "W-9 not on file" while status is not Received. Paying is still allowed (the user decides). The warning also appears next to the affiliate on a client's commission box.
6. **Payments:** no change to the engine; add tests proving affiliate earns 10% on package only, stops on cancel, nothing on ACE.

## Left to the builder
Exact wording and placement of badges, migration naming, test fixtures (invented people only; no real client data).
