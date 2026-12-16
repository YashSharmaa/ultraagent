ALTER TABLE "browser_sessions" ADD COLUMN "task_id" uuid;--> statement-breakpoint
CREATE INDEX "browser_sessions_task_idx" ON "browser_sessions" USING btree ("task_id");