CREATE TABLE "account_pauses" (
	"user_id" text PRIMARY KEY NOT NULL,
	"paused_from_channel" text NOT NULL,
	"paused_from_subject" text NOT NULL,
	"paused_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "scheduled_agent_runs" ADD COLUMN "read_tools" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "account_pauses" ADD CONSTRAINT "account_pauses_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;