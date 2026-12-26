-- Before the migrations: legal forms and VAT periods that only one of the two series knows (docs/beslissingen-belgie.md
-- BE46). Daelder's own checks do not know a Belgian company or a monthly return, and the check of 0000_belgium.sql does
-- not know a vof. These administrations get a value that every check knows while the migrations run; restore.sql puts
-- theirs back in the same transaction. The triggers are off because nothing is chosen anew.
CREATE TABLE app.parked_administrations AS
	SELECT id AS administration_id, legal_form, vat_period FROM administrations
	 WHERE legal_form NOT IN ('sole_proprietorship', 'private_limited') OR vat_period NOT IN ('quarter', 'none');
--> statement-breakpoint
ALTER TABLE administrations DISABLE TRIGGER USER;
UPDATE administrations a SET legal_form = 'sole_proprietorship', vat_period = CASE WHEN a.vat_period = 'none' THEN 'none' ELSE 'quarter' END
  FROM app.parked_administrations p WHERE p.administration_id = a.id;
ALTER TABLE administrations ENABLE TRIGGER USER;
