CREATE TABLE "channel_declines" (
	"channel" text NOT NULL,
	"handle_hash" text NOT NULL,
	"market" text,
	"country" text,
	"declined_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_declines_channel_handle_hash_pk" PRIMARY KEY("channel","handle_hash")
);
--> statement-breakpoint
CREATE TABLE "channel_identities" (
	"channel" text NOT NULL,
	"external_id" text NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"country" text,
	"phone_e164" text,
	"phone_verified_at" timestamp (3) with time zone,
	"method" text NOT NULL,
	"timezone" text,
	"disclosed_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_identities_channel_external_id_pk" PRIMARY KEY("channel","external_id")
);
--> statement-breakpoint
CREATE TABLE "conversation_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "conversation_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"conversation_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"direction" text NOT NULL,
	"body" text NOT NULL,
	"provider_event_id" text,
	"provider_message_id" text,
	"claim_key" text,
	"claimed_at" timestamp (3) with time zone,
	"dispatched_at" timestamp (3) with time zone,
	"idempotency_key" text,
	"turn_key" text,
	"status" text NOT NULL,
	"cut_at" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_messages_direction_check" CHECK ("conversation_messages"."direction" IN ('in', 'out')),
	CONSTRAINT "conversation_messages_status_check" CHECK ("conversation_messages"."status" IN ('received', 'sending', 'sent', 'suppressed', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "conversation_turns" (
	"turn_key" text PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"market" text NOT NULL,
	"stages" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tags" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"outcome" text,
	"error_code" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel" text NOT NULL,
	"provider_conversation_id" text NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_documents" (
	"key" text PRIMARY KEY NOT NULL,
	"content" text NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channel_identities" ADD CONSTRAINT "channel_identities_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_messages" ADD CONSTRAINT "conversation_messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_identities_user_idx" ON "channel_identities" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_messages_event_uidx" ON "conversation_messages" USING btree ("channel","provider_event_id") WHERE "conversation_messages"."provider_event_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_messages_outbound_uidx" ON "conversation_messages" USING btree ("conversation_id","idempotency_key") WHERE "conversation_messages"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "conversation_messages_conversation_idx" ON "conversation_messages" USING btree ("conversation_id","id");--> statement-breakpoint
CREATE INDEX "conversation_messages_unclaimed_idx" ON "conversation_messages" USING btree ("conversation_id","id") WHERE "conversation_messages"."direction" = 'in' AND "conversation_messages"."claim_key" IS NULL;--> statement-breakpoint
CREATE INDEX "conversation_turns_conversation_idx" ON "conversation_turns" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "conversations_provider_uidx" ON "conversations" USING btree ("channel","provider_conversation_id");--> statement-breakpoint
CREATE INDEX "conversations_user_idx" ON "conversations" USING btree ("user_id");