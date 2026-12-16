CREATE TABLE "browser_recipes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"market" text NOT NULL,
	"site" text NOT NULL,
	"flow" text NOT NULL,
	"version" integer NOT NULL,
	"recipe" jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"successes" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp (3) with time zone,
	CONSTRAINT "browser_recipes_status_check" CHECK ("browser_recipes"."status" in ('active', 'stale')),
	CONSTRAINT "browser_recipes_flow_check" CHECK ("browser_recipes"."flow" ~ '^[a-z][a-z0-9_]{0,39}$'),
	CONSTRAINT "browser_recipes_counts_check" CHECK ("browser_recipes"."successes" >= 0 and "browser_recipes"."failures" >= 0 and "browser_recipes"."consecutive_failures" >= 0)
);
--> statement-breakpoint
ALTER TABLE "browser_recipes" ADD CONSTRAINT "browser_recipes_membership_fkey" FOREIGN KEY ("workspace_id","created_by_user_id") REFERENCES "public"."workspace_memberships"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "browser_recipes_flow_idx" ON "browser_recipes" USING btree ("workspace_id","market","site","flow");--> statement-breakpoint
CREATE INDEX "browser_recipes_user_idx" ON "browser_recipes" USING btree ("created_by_user_id");