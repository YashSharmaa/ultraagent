-- Each closed-beta place's own terms (CBA12): its level (founder spends the market's effective day and
-- has no window, never an operator's powers), a day of its own, features off for this tester alone,
-- and a pause. Every existing row is a tester's with none of these, as before.
ALTER TABLE "beta_invites" ADD COLUMN "level" text DEFAULT 'tester' NOT NULL;--> statement-breakpoint
ALTER TABLE "beta_invites" ADD COLUMN "day_micros" integer;--> statement-breakpoint
ALTER TABLE "beta_invites" ADD COLUMN "features_off" text[];--> statement-breakpoint
ALTER TABLE "beta_invites" ADD COLUMN "paused_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "beta_invites" ADD CONSTRAINT "beta_invites_level_check" CHECK ("beta_invites"."level" in ('tester', 'founder'));--> statement-breakpoint
ALTER TABLE "beta_invites" ADD CONSTRAINT "beta_invites_day_check" CHECK ("beta_invites"."day_micros" is null or "beta_invites"."day_micros" between 100000 and 100000000);