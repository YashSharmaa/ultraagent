CREATE TABLE "request_windows" (
	"door" text NOT NULL,
	"source" text NOT NULL,
	"window_start" timestamp (3) with time zone NOT NULL,
	"used" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "request_windows_door_source_window_start_pk" PRIMARY KEY("door","source","window_start")
);
--> statement-breakpoint
CREATE TABLE "waitlist_entries" (
	"number_hash" text PRIMARY KEY NOT NULL,
	"sealed_number" text NOT NULL,
	"country" text NOT NULL,
	"market" text NOT NULL,
	"consent_wording" text NOT NULL,
	"consented_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "waitlist_entries_country_check" CHECK ("waitlist_entries"."country" ~ '^[A-Z]{2}$'),
	CONSTRAINT "waitlist_entries_wording_check" CHECK ("waitlist_entries"."consent_wording" ~ '^[a-f0-9]{16}$')
);
--> statement-breakpoint
CREATE INDEX "request_windows_start_idx" ON "request_windows" USING btree ("door","window_start");--> statement-breakpoint
CREATE INDEX "waitlist_entries_expires_idx" ON "waitlist_entries" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "waitlist_entries_market_idx" ON "waitlist_entries" USING btree ("market");--> statement-breakpoint
CREATE INDEX "audit_events_at_idx" ON "audit_events" USING btree ("at");