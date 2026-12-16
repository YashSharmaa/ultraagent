-- A lead's invite as a single-use link of its own (WLA1 to WLA3): the open link's hash, when it runs out and
-- who invited, and a lead's block (WLA8); and the email domains a founder blocked (WLA9). Only adds: a row
-- from before holds no link and is not blocked. `invite_id` now names the place a link gave at proof.
CREATE TABLE "waitlist_blocked_domains" (
	"domain" text PRIMARY KEY NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "waitlist_blocked_domains_domain_check" CHECK ("waitlist_blocked_domains"."domain" ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$' AND length("waitlist_blocked_domains"."domain") <= 253)
);
--> statement-breakpoint
ALTER TABLE "waitlist_leads" ADD COLUMN "invite_link_hash" text;--> statement-breakpoint
ALTER TABLE "waitlist_leads" ADD COLUMN "invite_expires_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "waitlist_leads" ADD COLUMN "invited_by" text;--> statement-breakpoint
ALTER TABLE "waitlist_leads" ADD COLUMN "blocked_at" timestamp (3) with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "waitlist_leads_link_idx" ON "waitlist_leads" USING btree ("invite_link_hash") WHERE "waitlist_leads"."invite_link_hash" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "waitlist_leads" ADD CONSTRAINT "waitlist_leads_link_check" CHECK ("waitlist_leads"."invite_link_hash" IS NULL OR "waitlist_leads"."invite_link_hash" ~ '^[a-f0-9]{64}$');