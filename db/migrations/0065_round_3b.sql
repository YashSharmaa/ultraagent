CREATE TABLE "memory_vectors" (
	"subject_ref" text NOT NULL,
	"wording_key" text NOT NULL,
	"model" text NOT NULL,
	"vector" real[] NOT NULL,
	"first_seen" date NOT NULL,
	"ended_on" date,
	"ended_by" text,
	CONSTRAINT "memory_vectors_subject_ref_model_wording_key_pk" PRIMARY KEY("subject_ref","model","wording_key")
);
--> statement-breakpoint
CREATE TABLE "travel_offers" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"conversation_id" text NOT NULL,
	"sealed_body" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "file_destinations" ADD COLUMN "picker_team_id" uuid;--> statement-breakpoint
ALTER TABLE "team_items" ADD COLUMN "conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "memory_vectors" ADD CONSTRAINT "memory_vectors_subject_ref_memory_documents_key_fk" FOREIGN KEY ("subject_ref") REFERENCES "public"."memory_documents"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_offers" ADD CONSTRAINT "travel_offers_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "travel_offers_user_idx" ON "travel_offers" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "travel_offers_expires_idx" ON "travel_offers" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "file_destinations" ADD CONSTRAINT "file_destinations_picker_team_id_teams_id_fk" FOREIGN KEY ("picker_team_id") REFERENCES "public"."teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_items" ADD CONSTRAINT "team_items_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_items_conversation_idx" ON "team_items" USING btree ("user_id","conversation_id");