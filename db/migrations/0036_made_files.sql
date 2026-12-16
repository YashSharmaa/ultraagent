CREATE TABLE "made_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"task_id" uuid,
	"kind" text NOT NULL,
	"format" text NOT NULL,
	"title" text NOT NULL,
	"name" text NOT NULL,
	"media_type" text NOT NULL,
	"bytes" integer NOT NULL,
	"blob_key" text NOT NULL,
	"link_token_hash" text,
	"link_expires_at" timestamp (3) with time zone,
	"page" jsonb,
	"sent_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "made_files_link_token_hash_unique" UNIQUE("link_token_hash"),
	CONSTRAINT "made_files_bytes_check" CHECK ("made_files"."bytes" >= 0)
);
--> statement-breakpoint
ALTER TABLE "made_files" ADD CONSTRAINT "made_files_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "made_files_conversation_idx" ON "made_files" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "made_files_task_idx" ON "made_files" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "made_files_expires_idx" ON "made_files" USING btree ("expires_at");