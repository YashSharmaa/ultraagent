ALTER TABLE "channel_identities" ADD COLUMN "timezone_source" text;--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "timezone_until" timestamp (3) with time zone;