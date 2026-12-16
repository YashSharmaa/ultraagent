CREATE TABLE "background_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"channel" text NOT NULL,
	"subject_hash" text NOT NULL,
	"origin_turn_key" text,
	"origin_message_id" text,
	"parent_id" uuid,
	"root_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"stop_reason" text,
	"label" text NOT NULL,
	"request" text NOT NULL,
	"assignment" text NOT NULL,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"granted_tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"read_only" boolean DEFAULT true NOT NULL,
	"tainted" boolean DEFAULT false NOT NULL,
	"taint_taken" boolean DEFAULT false NOT NULL,
	"readable_addresses" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"step_limit" integer NOT NULL,
	"steps_used" integer DEFAULT 0 NOT NULL,
	"sources_read" integer DEFAULT 0 NOT NULL,
	"deadline_at" timestamp (3) with time zone NOT NULL,
	"budget_micros" integer NOT NULL,
	"spent_micros" integer DEFAULT 0 NOT NULL,
	"trace_id" text NOT NULL,
	"lease_token" uuid,
	"progress_at" timestamp (3) with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"session_id" text,
	"session_retired" boolean DEFAULT false NOT NULL,
	"retry_used" boolean DEFAULT false NOT NULL,
	"report" jsonb,
	"judged" jsonb,
	"verdict" text,
	"question" jsonb,
	"status_lines" integer DEFAULT 0 NOT NULL,
	"last_status_at" timestamp (3) with time zone,
	"delivery_lease_until" timestamp (3) with time zone,
	"delivered_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp (3) with time zone,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp (3) with time zone,
	CONSTRAINT "background_tasks_status_check" CHECK ("background_tasks"."status" IN ('queued', 'running', 'waiting_approval', 'judging', 'done', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "task_evidence" (
	"task_id" uuid NOT NULL,
	"id" text NOT NULL,
	"kind" text NOT NULL,
	"source" text NOT NULL,
	"url" text,
	"text" text NOT NULL,
	"action" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_evidence_task_id_id_pk" PRIMARY KEY("task_id","id")
);
--> statement-breakpoint
ALTER TABLE "background_tasks" ADD CONSTRAINT "background_tasks_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "background_tasks" ADD CONSTRAINT "background_tasks_parent_fkey" FOREIGN KEY ("parent_id") REFERENCES "public"."background_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_evidence" ADD CONSTRAINT "task_evidence_task_id_background_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."background_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "background_tasks_open_idx" ON "background_tasks" USING btree ("conversation_id","created_at") WHERE "background_tasks"."status" IN ('queued', 'running', 'waiting_approval', 'judging');--> statement-breakpoint
CREATE INDEX "background_tasks_subject_open_idx" ON "background_tasks" USING btree ("subject_hash") WHERE "background_tasks"."status" IN ('queued', 'running', 'waiting_approval', 'judging');--> statement-breakpoint
CREATE INDEX "background_tasks_market_running_idx" ON "background_tasks" USING btree ("market") WHERE "background_tasks"."status" IN ('running', 'waiting_approval');--> statement-breakpoint
CREATE INDEX "background_tasks_queue_idx" ON "background_tasks" USING btree ("created_at") WHERE "background_tasks"."status" = 'queued';--> statement-breakpoint
CREATE INDEX "background_tasks_root_idx" ON "background_tasks" USING btree ("root_id");--> statement-breakpoint
CREATE INDEX "background_tasks_retire_idx" ON "background_tasks" USING btree ("finished_at") WHERE "background_tasks"."finished_at" IS NOT NULL AND "background_tasks"."session_retired" = false AND "background_tasks"."session_id" IS NOT NULL;