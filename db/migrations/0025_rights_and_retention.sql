CREATE TABLE "break_glass_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"subject_hash" text NOT NULL,
	"opened_by" text NOT NULL,
	"reason_code" text NOT NULL,
	"opened_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"closed_at" timestamp (3) with time zone,
	"closed_by" text,
	CONSTRAINT "break_glass_grants_reason_check" CHECK ("break_glass_grants"."reason_code" ~ '^[a-z0-9_.-]{1,64}$')
);
--> statement-breakpoint
CREATE TABLE "consent_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_hash" text NOT NULL,
	"channel" text NOT NULL,
	"market" text,
	"scope" text NOT NULL,
	"action" text NOT NULL,
	"source" text NOT NULL,
	"template" text,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"keep_until" timestamp (3) with time zone,
	CONSTRAINT "consent_records_scope_check" CHECK ("consent_records"."scope" IN ('ai_processing', 'proactive', 'health_facts')),
	CONSTRAINT "consent_records_action_check" CHECK ("consent_records"."action" IN ('given', 'withdrawn')),
	CONSTRAINT "consent_records_source_check" CHECK ("consent_records"."source" ~ '^[a-z_]{1,40}$'),
	CONSTRAINT "consent_records_template_check" CHECK ("consent_records"."template" IS NULL OR "consent_records"."template" ~ '^[A-Za-z0-9_.:-]{1,64}$')
);
--> statement-breakpoint
CREATE TABLE "erasure_receipts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"body" jsonb NOT NULL,
	"key_id" text NOT NULL,
	"signature" text NOT NULL,
	"keep_until" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "export_links" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"request_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"used_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rights_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"outcome" text,
	"subject_hash" text,
	"user_id" text,
	"workspace_id" text,
	"channel" text NOT NULL,
	"market" text NOT NULL,
	"provider_conversation_id" text,
	"delivery_hint" text,
	"opened_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"due_at" timestamp (3) with time zone,
	"due_words" text NOT NULL,
	"due_source" text,
	"target_at" timestamp (3) with time zone NOT NULL,
	"closed_at" timestamp (3) with time zone,
	"receipt_id" uuid,
	"lease_until" timestamp (3) with time zone,
	"keep_until" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "rights_requests_kind_check" CHECK ("rights_requests"."kind" IN ('know', 'did', 'export', 'erase', 'consent')),
	CONSTRAINT "rights_requests_status_check" CHECK ("rights_requests"."status" IN ('asked', 'approved', 'running', 'held', 'receipt_owed', 'closed')),
	CONSTRAINT "rights_requests_outcome_check" CHECK ("rights_requests"."outcome" IS NULL OR "rights_requests"."outcome" ~ '^[a-z_]{1,40}$')
);
--> statement-breakpoint
CREATE TABLE "statutory_holds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"subject_hash" text,
	"market" text NOT NULL,
	"class" text NOT NULL,
	"obligation" text NOT NULL,
	"wrapped_key" text NOT NULL,
	"ciphertext" text NOT NULL,
	"processed_at" timestamp (3) with time zone NOT NULL,
	"held_until" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "last_inbound_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "memory_documents" ADD COLUMN "workspace_id" text;--> statement-breakpoint
ALTER TABLE "break_glass_grants" ADD CONSTRAINT "break_glass_grants_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "export_links" ADD CONSTRAINT "export_links_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "break_glass_grants_conversation_idx" ON "break_glass_grants" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "consent_records_subject_idx" ON "consent_records" USING btree ("subject_hash","at");--> statement-breakpoint
CREATE INDEX "consent_records_keep_idx" ON "consent_records" USING btree ("keep_until");--> statement-breakpoint
CREATE INDEX "erasure_receipts_keep_idx" ON "erasure_receipts" USING btree ("keep_until");--> statement-breakpoint
CREATE INDEX "export_links_expires_idx" ON "export_links" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "rights_requests_open_idx" ON "rights_requests" USING btree ("status","opened_at") WHERE "rights_requests"."status" <> 'closed';--> statement-breakpoint
CREATE INDEX "rights_requests_subject_idx" ON "rights_requests" USING btree ("subject_hash");--> statement-breakpoint
CREATE INDEX "rights_requests_user_idx" ON "rights_requests" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "rights_requests_keep_idx" ON "rights_requests" USING btree ("keep_until");--> statement-breakpoint
CREATE INDEX "statutory_holds_until_idx" ON "statutory_holds" USING btree ("held_until");--> statement-breakpoint
CREATE INDEX "statutory_holds_subject_idx" ON "statutory_holds" USING btree ("subject_hash");--> statement-breakpoint
ALTER TABLE "memory_documents" ADD CONSTRAINT "memory_documents_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_documents_workspace_idx" ON "memory_documents" USING btree ("workspace_id");