CREATE TABLE "action_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"channel" text NOT NULL,
	"subject_hash" text NOT NULL,
	"tag" text NOT NULL,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"card" jsonb NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "action_cards_source_check" CHECK ("action_cards"."source" IN ('forward', 'photo', 'share', 'voice')),
	CONSTRAINT "action_cards_state_check" CHECK ("action_cards"."state" IN ('open', 'settled'))
);
--> statement-breakpoint
CREATE TABLE "automation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"automation_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"trigger" text NOT NULL,
	"outcome" text NOT NULL,
	"line" text NOT NULL,
	"offer_id" uuid,
	"message_key" text,
	"step" jsonb,
	"step_state" text,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_runs_trigger_check" CHECK ("automation_runs"."trigger" IN ('schedule', 'place', 'fallback', 'manual', 'alarm')),
	CONSTRAINT "automation_runs_outcome_check" CHECK ("automation_runs"."outcome" IN ('offered', 'told', 'quiet', 'unreadable', 'held', 'skipped')),
	CONSTRAINT "automation_runs_step_check" CHECK ("automation_runs"."step_state" IS NULL OR "automation_runs"."step_state" IN ('asked', 'done', 'declined', 'failed')),
	CONSTRAINT "automation_runs_line_check" CHECK (char_length("automation_runs"."line") between 1 and 240)
);
--> statement-breakpoint
CREATE TABLE "automations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"channel" text NOT NULL,
	"subject_hash" text NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"spec" jsonb NOT NULL,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"next_run_at" timestamp (3) with time zone,
	"last_run_at" timestamp (3) with time zone,
	"runs" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automations_kind_check" CHECK ("automations"."kind" IN ('standing', 'countdown')),
	CONSTRAINT "automations_status_check" CHECK ("automations"."status" IN ('active', 'paused', 'done', 'deleted', 'expired', 'failed')),
	CONSTRAINT "automations_label_check" CHECK (char_length("automations"."label") between 1 and 120),
	CONSTRAINT "automations_counts_check" CHECK ("automations"."runs" >= 0 and "automations"."failures" >= 0)
);
--> statement-breakpoint
CREATE TABLE "recap_choices" (
	"conversation_id" uuid PRIMARY KEY NOT NULL,
	"off" boolean DEFAULT false NOT NULL,
	"last_week" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chain_journal" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "chain_journal_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"chain_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"code" text NOT NULL,
	"place" integer,
	"count" integer,
	"minor" integer,
	"currency" text,
	"said" boolean DEFAULT false NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chain_steps" (
	"chain_id" uuid NOT NULL,
	"place" integer NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"outcome" text,
	"legs" integer DEFAULT 0 NOT NULL,
	"task_id" uuid,
	"monitor_id" uuid,
	"offer_id" uuid,
	"schedule_id" text,
	"findings" jsonb,
	"carry" text,
	"told" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"told_minor" integer,
	"wake_at" timestamp (3) with time zone,
	"started_at" timestamp (3) with time zone,
	"ended_at" timestamp (3) with time zone,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chain_steps_chain_id_place_pk" PRIMARY KEY("chain_id","place"),
	CONSTRAINT "chain_steps_status_check" CHECK ("chain_steps"."status" IN ('pending', 'running', 'waiting', 'done', 'skipped', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "chains" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"errand_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"channel" text NOT NULL,
	"subject_hash" text NOT NULL,
	"plan" jsonb NOT NULL,
	"request" text,
	"vouched_hosts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"cursor" integer DEFAULT 1 NOT NULL,
	"round" integer DEFAULT 1 NOT NULL,
	"wake_at" timestamp (3) with time zone,
	"lease_token" uuid,
	"lease_until" timestamp (3) with time zone,
	"budget_micros" integer NOT NULL,
	"spent_micros" integer DEFAULT 0 NOT NULL,
	"estimate_micros" integer NOT NULL,
	"start_offer_id" uuid,
	"budget_offer_id" uuid,
	"zone" text,
	"ends_at" timestamp (3) with time zone NOT NULL,
	"owed" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"owed_at" timestamp (3) with time zone,
	"ended_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chains_errand_id_unique" UNIQUE("errand_id"),
	CONSTRAINT "chains_status_check" CHECK ("chains"."status" IN ('planned', 'running', 'waiting', 'sleeping', 'paused', 'done', 'failed', 'cancelled')),
	CONSTRAINT "chains_cursor_check" CHECK ("chains"."cursor" >= 1),
	CONSTRAINT "chains_budget_check" CHECK ("chains"."budget_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "errand_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"place" integer NOT NULL,
	"bounds" jsonb NOT NULL,
	"uses_left" integer NOT NULL,
	"offer_id" uuid,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"revoked_at" timestamp (3) with time zone,
	"used_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "errand_grants_uses_check" CHECK ("errand_grants"."uses_left" >= 0)
);
--> statement-breakpoint
CREATE TABLE "channel_pairing_misses" (
	"channel" text NOT NULL,
	"subject_hash" text NOT NULL,
	"misses" integer DEFAULT 0 NOT NULL,
	"since" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_pairing_misses_channel_subject_hash_pk" PRIMARY KEY("channel","subject_hash")
);
--> statement-breakpoint
CREATE TABLE "channel_pairings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"home_user_id" text NOT NULL,
	"home_channel" text NOT NULL,
	"home_external_id" text NOT NULL,
	"home_conversation_id" uuid NOT NULL,
	"market" text NOT NULL,
	"for_channel" text NOT NULL,
	"code_hash" text NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"joiner_external_id" text,
	"joiner_user_id" text,
	"joiner_conversation_id" uuid,
	"replaces_external_id" text,
	"folded_user_id" text,
	"question_key" text,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_pairings_state_check" CHECK ("channel_pairings"."state" IN ('waiting', 'presented', 'linked', 'declined', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "urgent_climbs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_key" text NOT NULL,
	"channel" text NOT NULL,
	"market" text NOT NULL,
	"kind" text NOT NULL,
	"sent_at" timestamp (3) with time zone NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"climbed_to" uuid,
	"reason" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "urgent_climbs_state_check" CHECK ("urgent_climbs"."state" IN ('waiting', 'climbed', 'settled'))
);
--> statement-breakpoint
CREATE TABLE "group_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"words" text NOT NULL,
	"due_at" timestamp (3) with time zone NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"posted_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deal_flow_decks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"message_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"attachment_id" text,
	"file_name" text NOT NULL,
	"sender" text NOT NULL,
	"sender_address" text,
	"subject" text NOT NULL,
	"received_at" timestamp (3) with time zone NOT NULL,
	"docsend_url" text,
	"state" text DEFAULT 'queued' NOT NULL,
	"failure" text,
	"facts" jsonb,
	"outcome" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp (3) with time zone,
	"read_at" timestamp (3) with time zone,
	CONSTRAINT "deal_flow_decks_state_check" CHECK ("deal_flow_decks"."state" IN ('queued', 'reading', 'read', 'failed', 'link'))
);
--> statement-breakpoint
CREATE TABLE "deal_flow_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tag" text NOT NULL,
	"user_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"market" text NOT NULL,
	"subject_hash" text NOT NULL,
	"provider" text NOT NULL,
	"status" text DEFAULT 'reading' NOT NULL,
	"since" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp (3) with time zone,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "deal_flow_runs_status_check" CHECK ("deal_flow_runs"."status" IN ('reading', 'done', 'stopped'))
);
--> statement-breakpoint
CREATE TABLE "investor_theses" (
	"user_id" text PRIMARY KEY NOT NULL,
	"subject_hash" text NOT NULL,
	"words" text NOT NULL,
	"criteria" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "portfolio_chase_rows" (
	"chase_id" uuid NOT NULL,
	"place" integer NOT NULL,
	"company" text NOT NULL,
	"domain" text NOT NULL,
	"contact" text,
	"message_id" text,
	"thread_id" text,
	"subject" text,
	"received_at" timestamp (3) with time zone,
	"numbers" jsonb,
	"nudged_at" timestamp (3) with time zone,
	CONSTRAINT "portfolio_chase_rows_chase_id_place_pk" PRIMARY KEY("chase_id","place")
);
--> statement-breakpoint
CREATE TABLE "portfolio_chases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tag" text NOT NULL,
	"user_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"market" text NOT NULL,
	"subject_hash" text NOT NULL,
	"provider" text NOT NULL,
	"month" text NOT NULL,
	"since" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"looked_at" timestamp (3) with time zone,
	"expires_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "portfolio_companies" (
	"user_id" text NOT NULL,
	"domain" text NOT NULL,
	"name" text NOT NULL,
	"contact" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portfolio_companies_user_id_domain_pk" PRIMARY KEY("user_id","domain")
);
--> statement-breakpoint
CREATE TABLE "group_polls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"kind" text NOT NULL,
	"question" text NOT NULL,
	"topic" text NOT NULL,
	"options" jsonb NOT NULL,
	"anonymous" boolean DEFAULT true NOT NULL,
	"multiple" boolean DEFAULT false NOT NULL,
	"counts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"voters" integer DEFAULT 0 NOT NULL,
	"next" text,
	"provider_message_id" text,
	"provider_poll_id" text,
	"closes_at" timestamp (3) with time zone NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"closed_at" timestamp (3) with time zone,
	"reported_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "presence_history" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "presence_history_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "presence_history_kind_check" CHECK ("presence_history"."kind" IN ('move', 'parked'))
);
--> statement-breakpoint
CREATE TABLE "presence_points" (
	"user_id" text PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"provider_message_id" text NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"at" timestamp (3) with time zone NOT NULL,
	"until" timestamp (3) with time zone NOT NULL,
	"moves" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "presence_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"history" boolean DEFAULT false NOT NULL,
	"pin_awaited_until" timestamp (3) with time zone,
	"changed_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "group_split_marks" (
	"split_id" uuid NOT NULL,
	"share" integer NOT NULL,
	"claimed_by" text,
	"claimed_at" timestamp (3) with time zone,
	"claim_expires_at" timestamp (3) with time zone,
	"confirmed_at" timestamp (3) with time zone,
	"nudged_at" timestamp (3) with time zone,
	CONSTRAINT "group_split_marks_split_id_share_pk" PRIMARY KEY("split_id","share")
);
--> statement-breakpoint
CREATE TABLE "group_splits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"label" text NOT NULL,
	"currency" text NOT NULL,
	"total_minor" integer NOT NULL,
	"payer" integer,
	"shares" jsonb NOT NULL,
	"had_charges" boolean DEFAULT false NOT NULL,
	"pay_kind" text DEFAULT 'none' NOT NULL,
	"card_message_id" text,
	"state" text DEFAULT 'open' NOT NULL,
	"links_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "group_splits_total_check" CHECK ("group_splits"."total_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "pay_details" (
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"sealed" text NOT NULL,
	"shown" text NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_details_user_id_kind_pk" PRIMARY KEY("user_id","kind")
);
--> statement-breakpoint
ALTER TABLE "errands" DROP CONSTRAINT "errands_kind_check";--> statement-breakpoint
ALTER TABLE "offers" DROP CONSTRAINT "offers_source_check";--> statement-breakpoint
ALTER TABLE "offers" DROP CONSTRAINT "offers_action_check";--> statement-breakpoint
ALTER TABLE "living_messages" DROP CONSTRAINT "living_messages_kind_check";--> statement-breakpoint
ALTER TABLE "monitors" DROP CONSTRAINT "monitors_kind_check";--> statement-breakpoint
ALTER TABLE "group_chats" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "group_chats" ADD COLUMN "owner_name" text;--> statement-breakpoint
ALTER TABLE "group_chats" ADD COLUMN "paused_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "group_chats" ADD COLUMN "pause_reason" text;--> statement-breakpoint
ALTER TABLE "group_chats" ADD COLUMN "pause_told_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "group_chats" ADD COLUMN "room_changed_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "group_chats" ADD COLUMN "room_confirmed_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "group_chats" ADD COLUMN "room_asked_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "action_cards" ADD CONSTRAINT "action_cards_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recap_choices" ADD CONSTRAINT "recap_choices_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_journal" ADD CONSTRAINT "chain_journal_chain_id_chains_id_fk" FOREIGN KEY ("chain_id") REFERENCES "public"."chains"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_journal" ADD CONSTRAINT "chain_journal_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_steps" ADD CONSTRAINT "chain_steps_chain_id_chains_id_fk" FOREIGN KEY ("chain_id") REFERENCES "public"."chains"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chains" ADD CONSTRAINT "chains_errand_id_errands_id_fk" FOREIGN KEY ("errand_id") REFERENCES "public"."errands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chains" ADD CONSTRAINT "chains_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "errand_grants" ADD CONSTRAINT "errand_grants_chain_id_chains_id_fk" FOREIGN KEY ("chain_id") REFERENCES "public"."chains"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "errand_grants" ADD CONSTRAINT "errand_grants_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_pairings" ADD CONSTRAINT "channel_pairings_home_user_id_user_id_fk" FOREIGN KEY ("home_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_pairings" ADD CONSTRAINT "channel_pairings_home_conversation_id_conversations_id_fk" FOREIGN KEY ("home_conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_pairings" ADD CONSTRAINT "channel_pairings_joiner_conversation_id_conversations_id_fk" FOREIGN KEY ("joiner_conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "urgent_climbs" ADD CONSTRAINT "urgent_climbs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "urgent_climbs" ADD CONSTRAINT "urgent_climbs_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_reminders" ADD CONSTRAINT "group_reminders_group_id_group_chats_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."group_chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_reminders" ADD CONSTRAINT "group_reminders_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_flow_decks" ADD CONSTRAINT "deal_flow_decks_run_id_deal_flow_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."deal_flow_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_flow_runs" ADD CONSTRAINT "deal_flow_runs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_flow_runs" ADD CONSTRAINT "deal_flow_runs_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_theses" ADD CONSTRAINT "investor_theses_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio_chase_rows" ADD CONSTRAINT "portfolio_chase_rows_chase_id_portfolio_chases_id_fk" FOREIGN KEY ("chase_id") REFERENCES "public"."portfolio_chases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio_chases" ADD CONSTRAINT "portfolio_chases_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio_chases" ADD CONSTRAINT "portfolio_chases_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio_companies" ADD CONSTRAINT "portfolio_companies_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_polls" ADD CONSTRAINT "group_polls_group_id_group_chats_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."group_chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_polls" ADD CONSTRAINT "group_polls_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "presence_history" ADD CONSTRAINT "presence_history_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "presence_points" ADD CONSTRAINT "presence_points_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "presence_points" ADD CONSTRAINT "presence_points_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "presence_settings" ADD CONSTRAINT "presence_settings_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_split_marks" ADD CONSTRAINT "group_split_marks_split_id_group_splits_id_fk" FOREIGN KEY ("split_id") REFERENCES "public"."group_splits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_splits" ADD CONSTRAINT "group_splits_group_id_group_chats_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."group_chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_splits" ADD CONSTRAINT "group_splits_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_details" ADD CONSTRAINT "pay_details_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "action_cards_tag_idx" ON "action_cards" USING btree ("conversation_id","tag");--> statement-breakpoint
CREATE INDEX "action_cards_open_idx" ON "action_cards" USING btree ("updated_at") WHERE "action_cards"."state" = 'open';--> statement-breakpoint
CREATE INDEX "action_cards_expires_idx" ON "action_cards" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_runs_n_uidx" ON "automation_runs" USING btree ("automation_id","n");--> statement-breakpoint
CREATE INDEX "automation_runs_conversation_idx" ON "automation_runs" USING btree ("conversation_id","at");--> statement-breakpoint
CREATE INDEX "automation_runs_offer_idx" ON "automation_runs" USING btree ("offer_id");--> statement-breakpoint
CREATE INDEX "automations_due_idx" ON "automations" USING btree ("status","next_run_at");--> statement-breakpoint
CREATE INDEX "automations_conversation_idx" ON "automations" USING btree ("conversation_id","status");--> statement-breakpoint
CREATE INDEX "automations_user_idx" ON "automations" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "chain_journal_chain_idx" ON "chain_journal" USING btree ("chain_id","at");--> statement-breakpoint
CREATE INDEX "chain_journal_conversation_idx" ON "chain_journal" USING btree ("conversation_id","at");--> statement-breakpoint
CREATE INDEX "chain_steps_task_idx" ON "chain_steps" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "chain_steps_monitor_idx" ON "chain_steps" USING btree ("monitor_id");--> statement-breakpoint
CREATE INDEX "chain_steps_offer_idx" ON "chain_steps" USING btree ("offer_id");--> statement-breakpoint
CREATE INDEX "chains_due_idx" ON "chains" USING btree ("wake_at") WHERE "chains"."status" IN ('running', 'waiting', 'sleeping') AND "chains"."wake_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "chains_owed_idx" ON "chains" USING btree ("owed_at") WHERE "chains"."owed_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "chains_conversation_idx" ON "chains" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "errand_grants_chain_idx" ON "errand_grants" USING btree ("chain_id","place");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_pairings_code_uidx" ON "channel_pairings" USING btree ("for_channel","code_hash") WHERE "channel_pairings"."state" = 'waiting';--> statement-breakpoint
CREATE INDEX "channel_pairings_home_idx" ON "channel_pairings" USING btree ("home_conversation_id");--> statement-breakpoint
CREATE INDEX "channel_pairings_expires_idx" ON "channel_pairings" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "channel_pairings_folded_idx" ON "channel_pairings" USING btree ("folded_user_id") WHERE "channel_pairings"."folded_user_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "urgent_climbs_message_uidx" ON "urgent_climbs" USING btree ("conversation_id","message_key");--> statement-breakpoint
CREATE INDEX "urgent_climbs_waiting_idx" ON "urgent_climbs" USING btree ("sent_at") WHERE "urgent_climbs"."state" = 'waiting';--> statement-breakpoint
CREATE INDEX "urgent_climbs_updated_idx" ON "urgent_climbs" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "group_reminders_due_idx" ON "group_reminders" USING btree ("state","due_at");--> statement-breakpoint
CREATE INDEX "group_reminders_group_idx" ON "group_reminders" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "deal_flow_decks_run_idx" ON "deal_flow_decks" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "deal_flow_decks_source_idx" ON "deal_flow_decks" USING btree ("run_id","message_id","file_name");--> statement-breakpoint
CREATE UNIQUE INDEX "deal_flow_runs_tag_idx" ON "deal_flow_runs" USING btree ("conversation_id","tag");--> statement-breakpoint
CREATE INDEX "deal_flow_runs_user_idx" ON "deal_flow_runs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "deal_flow_runs_expires_idx" ON "deal_flow_runs" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "portfolio_chases_tag_idx" ON "portfolio_chases" USING btree ("conversation_id","tag");--> statement-breakpoint
CREATE INDEX "portfolio_chases_user_idx" ON "portfolio_chases" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "portfolio_chases_expires_idx" ON "portfolio_chases" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "group_polls_provider_uidx" ON "group_polls" USING btree ("provider_poll_id");--> statement-breakpoint
CREATE INDEX "group_polls_open_idx" ON "group_polls" USING btree ("state","closes_at");--> statement-breakpoint
CREATE INDEX "group_polls_group_idx" ON "group_polls" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "group_polls_expiry_idx" ON "group_polls" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "presence_history_user_idx" ON "presence_history" USING btree ("user_id","kind","at");--> statement-breakpoint
CREATE INDEX "presence_history_expires_idx" ON "presence_history" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "presence_points_until_idx" ON "presence_points" USING btree ("until");--> statement-breakpoint
CREATE INDEX "group_split_marks_claims_idx" ON "group_split_marks" USING btree ("claim_expires_at");--> statement-breakpoint
CREATE INDEX "group_splits_group_idx" ON "group_splits" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "group_splits_expiry_idx" ON "group_splits" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "errands" ADD CONSTRAINT "errands_kind_check" CHECK ("errands"."kind" IN ('job', 'watch', 'routine', 'reminder', 'loop', 'chain', 'automation'));--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_source_check" CHECK ("offers"."source" IN ('card', 'turn', 'watch', 'help', 'failure', 'forward', 'voice', 'automation'));--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_action_check" CHECK ("offers"."action" IN ('checkout', 'flight', 'restart', 'keep_going', 'tool', 'chain'));--> statement-breakpoint
ALTER TABLE "living_messages" ADD CONSTRAINT "living_messages_kind_check" CHECK ("living_messages"."kind" IN ('job', 'board', 'screen', 'checklist', 'work', 'automation'));--> statement-breakpoint
ALTER TABLE "monitors" ADD CONSTRAINT "monitors_kind_check" CHECK ("monitors"."kind" in ('price', 'reply', 'calendar', 'page', 'filed', 'fare', 'slot', 'brief', 'place'));