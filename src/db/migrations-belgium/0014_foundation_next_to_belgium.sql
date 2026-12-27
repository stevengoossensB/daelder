-- Daelder's own 0021 replaces the check on the legal form with one that only knows the Dutch forms. This is the check
-- for both countries again, now with the stichting and vereniging for the Netherlands (docs/beslissingen-belgie.md BE46).
ALTER TABLE "administrations" DROP CONSTRAINT "administrations_legal_form_check";
--> statement-breakpoint
ALTER TABLE "administrations" ADD CONSTRAINT "administrations_legal_form_check" CHECK (("bookkeeping_country" = 'NL' and "legal_form" in ('sole_proprietorship', 'partnership', 'private_limited', 'foundation_or_association')) or ("bookkeeping_country" = 'BE' and "legal_form" in ('sole_proprietorship', 'company')));
