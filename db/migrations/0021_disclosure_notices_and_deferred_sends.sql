ALTER TABLE "channel_onboarding" DROP CONSTRAINT "channel_onboarding_stage_check";--> statement-breakpoint
ALTER TABLE "conversation_messages" DROP CONSTRAINT "conversation_messages_status_check";--> statement-breakpoint
ALTER TABLE "conversation_messages" ADD COLUMN "deferred" jsonb;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "last_notice_at" timestamp (3) with time zone;--> statement-breakpoint
CREATE INDEX "conversation_messages_deferred_idx" ON "conversation_messages" USING btree ("id") WHERE "conversation_messages"."status" = 'deferred';--> statement-breakpoint
ALTER TABLE "channel_declines" DROP COLUMN "market";--> statement-breakpoint
ALTER TABLE "channel_onboarding" ADD CONSTRAINT "channel_onboarding_stage_check" CHECK ("channel_onboarding"."stage" IN ('consent_asked', 'contact_asked', 'closed', 'declined', 'admitted', 'revoked'));--> statement-breakpoint
ALTER TABLE "conversation_messages" ADD CONSTRAINT "conversation_messages_status_check" CHECK ("conversation_messages"."status" IN ('received', 'sending', 'sent', 'suppressed', 'failed', 'deferred'));