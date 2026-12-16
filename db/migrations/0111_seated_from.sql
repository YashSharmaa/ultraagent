-- A place in the closed beta's market of places alone (CBA1): the market the person's own number
-- places them in, which their seat names once it is spent, so the gate can turn them away when that
-- market comes off the list or is held (CBA3). NULL for every other place and every invite by code.
ALTER TABLE "beta_invites" ADD COLUMN "seated_from" text;--> statement-breakpoint
ALTER TABLE "beta_invites" ADD CONSTRAINT "beta_invites_seated_from_check" CHECK ("beta_invites"."seated_from" is null or "beta_invites"."seated_from" ~ '^[a-z][a-z0-9-]*$');
