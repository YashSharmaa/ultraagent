ALTER TABLE "scheduled_agent_jobs" DROP CONSTRAINT "scheduled_agent_jobs_conversation_channel_check";--> statement-breakpoint
UPDATE "scheduled_agent_jobs" SET "conversation_channel" = 'imessage', "status" = CASE WHEN "status" = 'active' THEN 'paused' ELSE "status" END WHERE "conversation_channel" = 'linq';--> statement-breakpoint
ALTER TABLE "scheduled_agent_jobs" ADD CONSTRAINT "scheduled_agent_jobs_conversation_channel_check" CHECK ("scheduled_agent_jobs"."conversation_channel" IN ('eve', 'imessage', 'telegram', 'whatsapp'));
