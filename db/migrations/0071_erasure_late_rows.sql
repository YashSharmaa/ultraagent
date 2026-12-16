CREATE TABLE "incognito_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"subject_hash" text NOT NULL,
	"market" text NOT NULL,
	"channel" text NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"ended_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "warmth_held_from" uuid;--> statement-breakpoint
ALTER TABLE "incognito_windows" ADD COLUMN "left" text;--> statement-breakpoint
ALTER TABLE "rights_requests" ADD COLUMN "late_rows_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "rights_requests" ADD COLUMN "late_subjects" text[];--> statement-breakpoint
ALTER TABLE "rights_requests" ADD COLUMN "late_person_ref" text;--> statement-breakpoint
ALTER TABLE "incognito_holds" ADD CONSTRAINT "incognito_holds_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incognito_holds" ADD CONSTRAINT "incognito_holds_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "incognito_holds_user_idx" ON "incognito_holds" USING btree ("user_id");