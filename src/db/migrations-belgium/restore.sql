-- After both series: the values that park.sql took away, against the checks as they are now.
ALTER TABLE administrations DISABLE TRIGGER USER;
UPDATE administrations a SET legal_form = p.legal_form, vat_period = p.vat_period
  FROM app.parked_administrations p WHERE p.administration_id = a.id;
ALTER TABLE administrations ENABLE TRIGGER USER;
--> statement-breakpoint
DROP TABLE app.parked_administrations;
