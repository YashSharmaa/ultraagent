CREATE TABLE "schedule_runs" (
	"name" text PRIMARY KEY NOT NULL,
	"last_run_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
DROP INDEX "purchases_approval_hash_idx";--> statement-breakpoint
ALTER TABLE "background_tasks" ADD COLUMN "vouched_hosts" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "purchases_user_approval_hash_idx" ON "purchases" USING btree ("user_id","approval_hash");