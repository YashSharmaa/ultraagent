-- Why a key link ended without a key taken (decision CK21): `refused` when the vendor refused the
-- key, `unchecked` when its check ended any other way, so the chat says which. One nullable
-- column: every row kept before this reads null, which is never said to be refused. No other
-- column or row changes.
ALTER TABLE "connector_attempts" ADD COLUMN "key_outcome" text;
