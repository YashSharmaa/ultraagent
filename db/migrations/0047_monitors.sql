CREATE TABLE "monitors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"market" text NOT NULL,
	"conversation_channel" text NOT NULL,
	"conversation_id" text NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"target" jsonb NOT NULL,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"host" text,
	"every_minutes" integer DEFAULT 60 NOT NULL,
	"faster_agreed" boolean DEFAULT false NOT NULL,
	"after_hit" text DEFAULT 'stop' NOT NULL,
	"offer" text DEFAULT 'none' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"next_check_at" timestamp (3) with time zone NOT NULL,
	"last_checked_at" timestamp (3) with time zone,
	"last_hit_at" timestamp (3) with time zone,
	"hits" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monitors_kind_check" CHECK ("monitors"."kind" in ('price', 'reply', 'calendar', 'page')),
	CONSTRAINT "monitors_status_check" CHECK ("monitors"."status" in ('active', 'paused', 'done', 'stopped', 'expired', 'failed')),
	CONSTRAINT "monitors_every_check" CHECK ("monitors"."every_minutes" >= 15 and "monitors"."every_minutes" <= 1440),
	CONSTRAINT "monitors_faster_check" CHECK ("monitors"."every_minutes" >= 60 or "monitors"."faster_agreed"),
	CONSTRAINT "monitors_counts_check" CHECK ("monitors"."hits" >= 0 and "monitors"."failures" >= 0),
	CONSTRAINT "monitors_label_check" CHECK (char_length("monitors"."label") between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "monitors" ADD CONSTRAINT "monitors_membership_fkey" FOREIGN KEY ("workspace_id","created_by_user_id") REFERENCES "public"."workspace_memberships"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "monitors_due_idx" ON "monitors" USING btree ("status","next_check_at");--> statement-breakpoint
CREATE INDEX "monitors_owner_idx" ON "monitors" USING btree ("workspace_id","created_by_user_id","status");--> statement-breakpoint
CREATE INDEX "monitors_host_idx" ON "monitors" USING btree ("host");