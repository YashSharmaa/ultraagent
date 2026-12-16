CREATE TABLE "code_recipe_run_files" (
	"run_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"folder" text NOT NULL,
	"received_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_recipe_run_files_run_id_folder_pk" PRIMARY KEY("run_id","folder")
);
--> statement-breakpoint
CREATE TABLE "compute_job_files" (
	"task_id" uuid NOT NULL,
	"root_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"folder" text NOT NULL,
	"way" text NOT NULL,
	"received_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "compute_job_files_task_id_folder_pk" PRIMARY KEY("task_id","folder")
);
--> statement-breakpoint
ALTER TABLE "compute_jobs" ADD COLUMN "files_recorded" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "compute_jobs" ADD COLUMN "forgotten_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "code_recipe_run_files" ADD CONSTRAINT "code_recipe_run_files_run_id_code_recipe_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."code_recipe_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_recipe_run_files" ADD CONSTRAINT "code_recipe_run_files_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_job_files" ADD CONSTRAINT "compute_job_files_task_id_background_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."background_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_job_files" ADD CONSTRAINT "compute_job_files_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "code_recipe_run_files_folder_idx" ON "code_recipe_run_files" USING btree ("conversation_id","folder");--> statement-breakpoint
CREATE INDEX "compute_job_files_folder_idx" ON "compute_job_files" USING btree ("conversation_id","folder");