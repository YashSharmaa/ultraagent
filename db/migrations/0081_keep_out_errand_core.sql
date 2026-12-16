-- The kinds of detail a person asked to keep out of anything sent for them (AE40): kinds and when
-- they were said, never a value. And the errand watch's core as it ships (core-build, AE130): no
-- told-once ledger and no replaced watch, which an earlier build of this branch made on local and
-- lane databases only; `IF EXISTS` lets those converge. Renumbered to 0081 after main's 0080 when
-- the branch met main (v0.33.6, AE158).
ALTER TABLE "user_profiles" ADD COLUMN IF NOT EXISTS "keep_out" jsonb;--> statement-breakpoint
DROP TABLE IF EXISTS "errand_replies_told";--> statement-breakpoint
ALTER TABLE "monitors" DROP COLUMN IF EXISTS "replaced_by";
