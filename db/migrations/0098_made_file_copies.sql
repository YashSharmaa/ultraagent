CREATE TABLE "made_file_copies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"made_file_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref" text NOT NULL,
	"provider" text,
	"url" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp (3) with time zone,
	"settled_at" timestamp (3) with time zone,
	CONSTRAINT "made_file_copies_kind_check" CHECK ("made_file_copies"."kind" IN ('message', 'store', 'send'))
);
--> statement-breakpoint
ALTER TABLE "made_file_copies" ADD CONSTRAINT "made_file_copies_made_file_id_made_files_id_fk" FOREIGN KEY ("made_file_id") REFERENCES "public"."made_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "made_file_copies" ADD CONSTRAINT "made_file_copies_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "made_file_copies_ref_uidx" ON "made_file_copies" USING btree ("made_file_id","kind","ref");--> statement-breakpoint
CREATE INDEX "made_file_copies_conversation_idx" ON "made_file_copies" USING btree ("conversation_id");