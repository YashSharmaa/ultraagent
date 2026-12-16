-- When a person was told their own address, once (AMH13, AMH19): set when a reply that says it
-- reached them. Every address made before this was made by the address tool, whose reply told it,
-- so each is marked told when it was made, and nobody hears it twice.
ALTER TABLE "agent_mail_addresses" ADD COLUMN "told_at" timestamp (3) with time zone;
--> statement-breakpoint
UPDATE "agent_mail_addresses" SET "told_at" = "created_at" WHERE "told_at" IS NULL;
