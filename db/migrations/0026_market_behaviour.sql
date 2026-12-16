CREATE TABLE "compliance_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"signal" text NOT NULL,
	"subject_hash" text NOT NULL,
	"market" text NOT NULL,
	"channel" text NOT NULL,
	"opened_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"due_at" timestamp (3) with time zone NOT NULL,
	"closed_at" timestamp (3) with time zone,
	"closed_by" text,
	"closed_reason" text,
	CONSTRAINT "compliance_cases_signal_check" CHECK ("compliance_cases"."signal" IN ('clinician', 'work_inbox'))
);
--> statement-breakpoint
CREATE TABLE "third_party_contacts" (
	"user_id" text NOT NULL,
	"recipient_hash" text NOT NULL,
	"first_sent_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "third_party_contacts_user_id_recipient_hash_pk" PRIMARY KEY("user_id","recipient_hash")
);
--> statement-breakpoint
ALTER TABLE "scheduled_agent_jobs" DROP CONSTRAINT "scheduled_agent_jobs_conversation_channel_check";--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "age_status" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "age_method" text;--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "age_checked_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "age_asked_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "second_channel" text;--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "second_channel_offered_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "crisis_until" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "say" text;--> statement-breakpoint
ALTER TABLE "third_party_contacts" ADD CONSTRAINT "third_party_contacts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "compliance_cases_open_uidx" ON "compliance_cases" USING btree ("subject_hash","signal") WHERE "compliance_cases"."closed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "compliance_cases_due_idx" ON "compliance_cases" USING btree ("due_at") WHERE "compliance_cases"."closed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "channel_identities_phone_idx" ON "channel_identities" USING btree ("phone_e164") WHERE "channel_identities"."phone_e164" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_identities" ADD CONSTRAINT "channel_identities_age_status_check" CHECK ("channel_identities"."age_status" IN ('unknown', 'adult', 'minor'));--> statement-breakpoint
ALTER TABLE "scheduled_agent_jobs" ADD CONSTRAINT "scheduled_agent_jobs_conversation_channel_check" CHECK ("scheduled_agent_jobs"."conversation_channel" IN ('eve', 'imessage', 'telegram', 'whatsapp', 'simulator'));--> statement-breakpoint
-- A schedule's messaging conversation is our own row from now on, and it says the market.
UPDATE "scheduled_agent_jobs" AS job
SET
  "conversation_id" = conversation."id"::text,
  "market" = COALESCE(job."market", conversation."market")
FROM "conversations" AS conversation
WHERE job."conversation_channel" <> 'eve'
  AND conversation."channel" = job."conversation_channel"
  AND 'better-auth:' || conversation."user_id" = job."created_by_user_id"
  AND (
    job."conversation_id" = conversation."provider_conversation_id"
    OR job."conversation_id" = conversation."id"::text
  );--> statement-breakpoint
-- Made before markets were stored with them. Whoever made it has one.
UPDATE "scheduled_agent_jobs" AS job
SET "market" = identity."market"
FROM "channel_identities" AS identity
WHERE job."market" IS NULL
  AND 'better-auth:' || identity."user_id" = job."created_by_user_id";
