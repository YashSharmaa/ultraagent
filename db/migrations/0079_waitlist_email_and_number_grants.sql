-- The closed beta (the founders, 2026-11-24, FD2; decisions CBT7 to CBT10, CBT20). An optional email
-- on a waitlist entry, sealed like the number under its own derived key, kept only for the founders
-- to write once a place is given and set to NULL in the transaction that gives it: NULL means none
-- was given, or a place took it. And a beta
-- invite bound to a waitlist number (the waitlist's own keyed hash), made when the founders accept
-- an entry: nobody is given its code, and the person's own message proving that number spends it.
-- NULL on every invite made before this, and on every invite made by code.
ALTER TABLE "waitlist_entries" ADD COLUMN "sealed_email" text;--> statement-breakpoint
ALTER TABLE "beta_invites" ADD COLUMN "number_hash" text;--> statement-breakpoint
CREATE INDEX "beta_invites_number_idx" ON "beta_invites" USING btree ("number_hash");--> statement-breakpoint
ALTER TABLE "beta_invites" ADD CONSTRAINT "beta_invites_number_check" CHECK ("beta_invites"."number_hash" is null or "beta_invites"."number_hash" ~ '^[a-f0-9]{32,64}$');
