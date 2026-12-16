-- A lead's block kept after its entry went (WLA17): the lead's keyed hash, when it was blocked and when
-- the kept block ends, 12 months on. Never an email or a name. Only adds a table.
CREATE TABLE "waitlist_blocked_leads" (
	"lead_hash" text PRIMARY KEY NOT NULL,
	"blocked_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "waitlist_blocked_leads_hash_check" CHECK ("waitlist_blocked_leads"."lead_hash" ~ '^[a-f0-9]{32}$')
);
--> statement-breakpoint
CREATE INDEX "waitlist_blocked_leads_expires_idx" ON "waitlist_blocked_leads" USING btree ("expires_at");