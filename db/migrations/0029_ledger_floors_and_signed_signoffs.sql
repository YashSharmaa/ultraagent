CREATE TABLE "crisis_count_reviews" (
	"year" integer PRIMARY KEY NOT NULL,
	"total" integer NOT NULL,
	"states" jsonb NOT NULL,
	"reviewed_by" text NOT NULL,
	"reviewed_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crisis_count_reviews_total_check" CHECK ("crisis_count_reviews"."total" >= 0)
);
--> statement-breakpoint
ALTER TABLE "audit_checkpoint_heads" ADD COLUMN "head_expires_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "audit_checkpoint_heads" ADD COLUMN "floor_seq" bigint;--> statement-breakpoint
ALTER TABLE "audit_checkpoint_heads" ADD COLUMN "floor_hash" text;--> statement-breakpoint
ALTER TABLE "audit_checkpoint_heads" ADD COLUMN "front_expires_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "audit_checkpoints" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_subjects" ADD COLUMN "link_proof" text;--> statement-breakpoint
ALTER TABLE "compliance_signoffs" ADD COLUMN "signature" text;--> statement-breakpoint
ALTER TABLE "conversation_messages" ADD COLUMN "carried_notice" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "rights_requests" ADD COLUMN "retry_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "rights_requests" ADD COLUMN "asked_as" text;--> statement-breakpoint
ALTER TABLE "rights_requests" ADD COLUMN "not_before" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "time_named" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "rights_requests_retry_idx" ON "rights_requests" USING btree ("retry_at") WHERE "rights_requests"."retry_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "rights_requests" ADD CONSTRAINT "rights_requests_asked_as_check" CHECK ("rights_requests"."asked_as" IS NULL OR "rights_requests"."asked_as" IN ('know', 'remember', 'did', 'export', 'erase'));