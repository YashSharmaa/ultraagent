-- The welcome note of the landing site's list (WLM2): when one is due, when it went, and how many
-- sends failed. A row joined before this release has none due, since its words did not name it.
ALTER TABLE "waitlist_leads" ADD COLUMN "welcome_due_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "waitlist_leads" ADD COLUMN "welcomed_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "waitlist_leads" ADD COLUMN "welcome_tries" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "waitlist_leads_welcome_idx" ON "waitlist_leads" USING btree ("welcome_due_at");