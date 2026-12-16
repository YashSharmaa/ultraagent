CREATE TABLE "channel_business_connections" (
	"channel" text NOT NULL,
	"connection_id" text NOT NULL,
	"owner_hash" text NOT NULL,
	"enabled" boolean NOT NULL,
	"can_reply" boolean NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_business_connections_channel_connection_id_pk" PRIMARY KEY("channel","connection_id")
);
--> statement-breakpoint
CREATE TABLE "channel_door_events" (
	"channel" text NOT NULL,
	"event_id" text NOT NULL,
	"seen_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_door_events_channel_event_id_pk" PRIMARY KEY("channel","event_id")
);
--> statement-breakpoint
CREATE TABLE "channel_onboarding" (
	"channel" text NOT NULL,
	"handle_hash" text NOT NULL,
	"stage" text NOT NULL,
	"prompts" integer DEFAULT 0 NOT NULL,
	"prompted_at" timestamp (3) with time zone,
	"consented_at" timestamp (3) with time zone,
	"consent_wording" text,
	"revoked_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_onboarding_channel_handle_hash_pk" PRIMARY KEY("channel","handle_hash"),
	CONSTRAINT "channel_onboarding_stage_check" CHECK ("channel_onboarding"."stage" IN ('consent_asked', 'contact_asked', 'closed', 'admitted', 'revoked'))
);
--> statement-breakpoint
ALTER TABLE "conversation_messages" ADD COLUMN "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "channel_business_connections_owner_idx" ON "channel_business_connections" USING btree ("owner_hash");--> statement-breakpoint
CREATE INDEX "channel_door_events_seen_idx" ON "channel_door_events" USING btree ("seen_at");