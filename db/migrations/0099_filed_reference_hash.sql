-- A keyed hash of a filed item's reference, kept beside its facts once they are sealed at rest (DAR4),
-- so a booking's later mail still finds it. Every row kept before this is null until the scheduler's
-- pass seals its facts and sets it (DAR6); until then the lookup opens those rows itself.
ALTER TABLE "filed_items" ADD COLUMN "reference_hash" text;
