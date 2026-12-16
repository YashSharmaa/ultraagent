-- The public waitlist (the founder, 2026-12-11; decisions JWL1 to JWL4): a name and an email left on the
-- landing site's own form, one row a person by a keyed hash of the email, each sealed under the
-- installation's key as waitlist_entries.sealed_email is. No operator reader role is granted it.
CREATE TABLE "waitlist_leads" (
	"lead_hash" text PRIMARY KEY NOT NULL,
	"sealed_email" text NOT NULL,
	"sealed_name" text NOT NULL,
	"consent_wording" text NOT NULL,
	"consented_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"from" text NOT NULL,
	CONSTRAINT "waitlist_leads_hash_check" CHECK ("waitlist_leads"."lead_hash" ~ '^[a-f0-9]{32}$'),
	CONSTRAINT "waitlist_leads_wording_check" CHECK ("waitlist_leads"."consent_wording" ~ '^[a-f0-9]{16}$'),
	CONSTRAINT "waitlist_leads_from_check" CHECK ("waitlist_leads"."from" IN ('site'))
);
--> statement-breakpoint
CREATE INDEX "waitlist_leads_expires_idx" ON "waitlist_leads" USING btree ("expires_at");