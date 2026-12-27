-- The model that read a receipt can differ from the model that was asked (a fallback after a refusal, or a
-- dated version). `model` stays what was asked. Existing rows keep null: it was not recorded.

ALTER TABLE "extractions" ADD COLUMN "answered_model" text;
