-- The chat's get-to-know asks since the sign-up page asks only a number (SMS7): when someone came
-- in through the door after this release, so nobody already in is ever asked; then when the agent
-- was asked to ask their name and their email, once each.
ALTER TABLE "channel_profiles" ADD COLUMN "get_to_know_from" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "channel_profiles" ADD COLUMN "name_asked_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "channel_profiles" ADD COLUMN "email_asked_at" timestamp (3) with time zone;
