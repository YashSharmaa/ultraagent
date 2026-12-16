-- A second look (SLK3, SLK4): one typed state per source job on its own row, one task per source
-- by a partial unique index (as a chain's leg), and the queued looks by person. Nullable: rows kept
-- before this have none, and queue nothing.
ALTER TABLE "background_tasks" ADD COLUMN "second_look" jsonb;
--> statement-breakpoint
CREATE UNIQUE INDEX "background_tasks_second_look_uidx" ON "background_tasks" USING btree ("origin_turn_key") WHERE "background_tasks"."origin_turn_key" LIKE 'second-look:%' AND "background_tasks"."id" = "background_tasks"."root_id";
--> statement-breakpoint
CREATE INDEX "background_tasks_second_look_queue_idx" ON "background_tasks" USING btree ("subject_hash") WHERE ("background_tasks"."second_look" ->> 'state') IN ('queued', 'decided');
