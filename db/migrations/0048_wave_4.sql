CREATE TABLE "agent_mail_addresses" (
	"user_id" text PRIMARY KEY NOT NULL,
	"local_part" text NOT NULL,
	"market" text NOT NULL,
	"turned_away" integer DEFAULT 0 NOT NULL,
	"last_turned_away_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_mail_addresses_local_part_unique" UNIQUE("local_part")
);
--> statement-breakpoint
CREATE TABLE "agent_mail_senders" (
	"user_id" text NOT NULL,
	"sender_hash" text NOT NULL,
	"masked" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_mail_senders_user_id_sender_hash_pk" PRIMARY KEY("user_id","sender_hash")
);
--> statement-breakpoint
CREATE TABLE "filed_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"source_id" text NOT NULL,
	"facts" jsonb NOT NULL,
	"received_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"notified_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "group_chats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel" text NOT NULL,
	"provider_conversation_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"owner_subject_hash" text NOT NULL,
	"market" text NOT NULL,
	"introduced_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "group_context" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "group_context_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"group_id" uuid NOT NULL,
	"provider_message_id" text NOT NULL,
	"sender_label" text,
	"body" text NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "status_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"component" text NOT NULL,
	"at" timestamp (3) with time zone NOT NULL,
	"severity" text NOT NULL,
	"code" text NOT NULL,
	CONSTRAINT "status_checks_severity_check" CHECK ("status_checks"."severity" IN ('ok', 'degraded', 'partial', 'down')),
	CONSTRAINT "status_checks_code_check" CHECK ("status_checks"."code" ~ '^[a-z0-9_.]{1,64}$')
);
--> statement-breakpoint
CREATE TABLE "status_days" (
	"component" text NOT NULL,
	"day" date NOT NULL,
	"checks" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"worst" text DEFAULT 'ok' NOT NULL,
	CONSTRAINT "status_days_component_day_pk" PRIMARY KEY("component","day"),
	CONSTRAINT "status_days_worst_check" CHECK ("status_days"."worst" IN ('ok', 'degraded', 'partial', 'down'))
);
--> statement-breakpoint
CREATE TABLE "status_incident_updates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"incident_id" uuid NOT NULL,
	"at" timestamp (3) with time zone NOT NULL,
	"status" text NOT NULL,
	"body" text NOT NULL,
	"by" text NOT NULL,
	CONSTRAINT "status_incident_updates_body_check" CHECK (length("status_incident_updates"."body") BETWEEN 1 AND 2000)
);
--> statement-breakpoint
CREATE TABLE "status_incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"components" text[] NOT NULL,
	"status" text NOT NULL,
	"impact" text NOT NULL,
	"automatic" boolean NOT NULL,
	"touched" boolean DEFAULT false NOT NULL,
	"opened_at" timestamp (3) with time zone NOT NULL,
	"moved_at" timestamp (3) with time zone NOT NULL,
	"resolved_at" timestamp (3) with time zone,
	CONSTRAINT "status_incidents_status_check" CHECK ("status_incidents"."status" IN ('investigating', 'identified', 'monitoring', 'resolved'))
);
--> statement-breakpoint
CREATE TABLE "status_notices" (
	"subscriber_id" uuid NOT NULL,
	"update_id" uuid NOT NULL,
	"sent_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "status_notices_subscriber_id_update_id_pk" PRIMARY KEY("subscriber_id","update_id")
);
--> statement-breakpoint
CREATE TABLE "status_subscribers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"list" text NOT NULL,
	"email_hash" text NOT NULL,
	"sealed_email" text NOT NULL,
	"consent_wording" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"confirm_sent_at" timestamp (3) with time zone,
	"confirm_token_hash" text,
	"confirmed_at" timestamp (3) with time zone,
	CONSTRAINT "status_subscribers_wording_check" CHECK ("status_subscribers"."consent_wording" ~ '^[a-f0-9]{16}$')
);
--> statement-breakpoint
ALTER TABLE "made_files" ADD COLUMN "share_token_hash" text;--> statement-breakpoint
ALTER TABLE "made_files" ADD COLUMN "share_expires_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "made_files" ADD COLUMN "shared_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "voice_replies" text;--> statement-breakpoint
ALTER TABLE "agent_mail_addresses" ADD CONSTRAINT "agent_mail_addresses_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mail_senders" ADD CONSTRAINT "agent_mail_senders_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "filed_items" ADD CONSTRAINT "filed_items_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_chats" ADD CONSTRAINT "group_chats_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_context" ADD CONSTRAINT "group_context_group_id_group_chats_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."group_chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_incident_updates" ADD CONSTRAINT "status_incident_updates_incident_id_status_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."status_incidents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_notices" ADD CONSTRAINT "status_notices_subscriber_id_status_subscribers_id_fk" FOREIGN KEY ("subscriber_id") REFERENCES "public"."status_subscribers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_notices" ADD CONSTRAINT "status_notices_update_id_status_incident_updates_id_fk" FOREIGN KEY ("update_id") REFERENCES "public"."status_incident_updates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "filed_items_source_uidx" ON "filed_items" USING btree ("user_id","source_id");--> statement-breakpoint
CREATE INDEX "filed_items_user_idx" ON "filed_items" USING btree ("user_id","received_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "filed_items_expiry_idx" ON "filed_items" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "filed_items_unnotified_idx" ON "filed_items" USING btree ("created_at") WHERE "filed_items"."notified_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "group_chats_provider_uidx" ON "group_chats" USING btree ("channel","provider_conversation_id");--> statement-breakpoint
CREATE INDEX "group_chats_owner_idx" ON "group_chats" USING btree ("owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "group_context_message_uidx" ON "group_context" USING btree ("group_id","provider_message_id");--> statement-breakpoint
CREATE INDEX "group_context_expiry_idx" ON "group_context" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "status_checks_component_at_idx" ON "status_checks" USING btree ("component","at");--> statement-breakpoint
CREATE INDEX "status_incident_updates_incident_idx" ON "status_incident_updates" USING btree ("incident_id","at");--> statement-breakpoint
CREATE INDEX "status_incidents_open_idx" ON "status_incidents" USING btree ("status") WHERE "status_incidents"."status" <> 'resolved';--> statement-breakpoint
CREATE INDEX "status_incidents_opened_idx" ON "status_incidents" USING btree ("opened_at");--> statement-breakpoint
CREATE UNIQUE INDEX "status_subscribers_hash_idx" ON "status_subscribers" USING btree ("list","email_hash");--> statement-breakpoint
CREATE INDEX "status_subscribers_unconfirmed_idx" ON "status_subscribers" USING btree ("created_at") WHERE "status_subscribers"."confirmed_at" IS NULL;--> statement-breakpoint
ALTER TABLE "made_files" ADD CONSTRAINT "made_files_share_token_hash_unique" UNIQUE("share_token_hash");--> statement-breakpoint
ALTER TABLE "channel_identities" ADD CONSTRAINT "channel_identities_voice_replies_check" CHECK ("channel_identities"."voice_replies" IN ('always', 'never'));