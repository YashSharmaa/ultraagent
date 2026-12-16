-- A founder's invite to a lead on the landing site's list (WLM30): when it is due to be mailed, when it
-- went, how many sends failed, the beta invite's id, and its code sealed under the lead's key until it
-- is mailed. Only adds: a row from before has none due.
ALTER TABLE "waitlist_leads" ADD COLUMN "invite_due_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "waitlist_leads" ADD COLUMN "invited_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "waitlist_leads" ADD COLUMN "invite_tries" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "waitlist_leads" ADD COLUMN "invite_id" uuid;--> statement-breakpoint
ALTER TABLE "waitlist_leads" ADD COLUMN "sealed_invite" text;--> statement-breakpoint
CREATE INDEX "waitlist_leads_invite_idx" ON "waitlist_leads" USING btree ("invite_due_at");