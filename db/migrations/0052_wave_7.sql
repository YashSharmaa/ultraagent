CREATE TABLE "board_states" (
	"conversation_id" uuid PRIMARY KEY NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"morning_on" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "send_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'holding' NOT NULL,
	"until" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "send_holds_kind_check" CHECK ("send_holds"."kind" IN ('mail', 'message')),
	CONSTRAINT "send_holds_status_check" CHECK ("send_holds"."status" IN ('holding', 'undone', 'sending', 'sent', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "errand_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "errand_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"conversation_id" uuid NOT NULL,
	"errand_id" uuid,
	"code" text NOT NULL,
	"claimed_by" text,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "errand_events_code_check" CHECK ("errand_events"."code" IN ('begun', 'paused', 'resumed', 'changed', 'cancelled', 'kept_going', 'restarted', 'ended', 'offered', 'taken', 'declined', 'status_asked'))
);
--> statement-breakpoint
CREATE TABLE "errand_messages" (
	"conversation_id" uuid NOT NULL,
	"ref" text NOT NULL,
	"errand_id" uuid,
	"offer_id" uuid,
	"role" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "errand_messages_conversation_id_ref_pk" PRIMARY KEY("conversation_id","ref"),
	CONSTRAINT "errand_messages_role_check" CHECK ("errand_messages"."role" IN ('reply', 'tap', 'topic'))
);
--> statement-breakpoint
CREATE TABLE "errand_steps" (
	"errand_id" uuid NOT NULL,
	"place" integer NOT NULL,
	"kind" text DEFAULT 'job' NOT NULL,
	"label" text NOT NULL,
	"task_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "errand_steps_errand_id_place_pk" PRIMARY KEY("errand_id","place")
);
--> statement-breakpoint
CREATE TABLE "errands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"channel" text NOT NULL,
	"subject_hash" text NOT NULL,
	"handle" integer NOT NULL,
	"kind" text NOT NULL,
	"source_id" text NOT NULL,
	"label" text NOT NULL,
	"origin_message_id" text,
	"thread_id" text,
	"plan" jsonb,
	"waiting_on" text,
	"paused_at" timestamp (3) with time zone,
	"paused_left_ms" integer,
	"ended_at" timestamp (3) with time zone,
	"outcome" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "errands_kind_check" CHECK ("errands"."kind" IN ('job', 'watch', 'routine', 'reminder', 'loop')),
	CONSTRAINT "errands_outcome_check" CHECK ("errands"."outcome" IS NULL OR "errands"."outcome" IN ('done', 'failed', 'cancelled')),
	CONSTRAINT "errands_handle_check" CHECK ("errands"."handle" >= 1),
	CONSTRAINT "errands_label_check" CHECK (char_length("errands"."label") between 1 and 120)
);
--> statement-breakpoint
CREATE TABLE "offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"channel" text NOT NULL,
	"errand_id" uuid,
	"source" text NOT NULL,
	"action" text NOT NULL,
	"label" text NOT NULL,
	"line" text NOT NULL,
	"tool" text,
	"slots" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"picks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pick" integer,
	"turn_key" text,
	"message_key" text,
	"state" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"answered_at" timestamp (3) with time zone,
	CONSTRAINT "offers_source_check" CHECK ("offers"."source" IN ('card', 'turn', 'watch', 'help', 'failure', 'forward', 'voice')),
	CONSTRAINT "offers_action_check" CHECK ("offers"."action" IN ('checkout', 'flight', 'restart', 'keep_going', 'tool')),
	CONSTRAINT "offers_state_check" CHECK ("offers"."state" IN ('open', 'taken', 'declined', 'expired', 'withdrawn')),
	CONSTRAINT "offers_tool_check" CHECK ("offers"."action" <> 'tool' OR "offers"."tool" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "result_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"errand_id" uuid,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"action" text NOT NULL,
	"label" text NOT NULL,
	"picks" jsonb NOT NULL,
	"pick" integer DEFAULT 1 NOT NULL,
	"message_key" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "result_sets_action_check" CHECK ("result_sets"."action" IN ('checkout', 'flight'))
);
--> statement-breakpoint
CREATE TABLE "pay_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"payee_address" text NOT NULL,
	"payee_name" text NOT NULL,
	"amount_minor" integer NOT NULL,
	"currency" text NOT NULL,
	"note" text,
	"reference" text,
	"source" text NOT NULL,
	"site" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"opened_at" timestamp (3) with time zone,
	CONSTRAINT "pay_links_amount_check" CHECK ("pay_links"."amount_minor" > 0),
	CONSTRAINT "pay_links_source_check" CHECK ("pay_links"."source" IN ('store_page', 'their_words'))
);
--> statement-breakpoint
CREATE TABLE "channel_profiles" (
	"channel" text NOT NULL,
	"external_id" text NOT NULL,
	"call_name" text,
	"call_name_source" text,
	"language" text,
	"language_source" text,
	"signup" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_profiles_channel_external_id_pk" PRIMARY KEY("channel","external_id"),
	CONSTRAINT "channel_profiles_name_check" CHECK ("channel_profiles"."call_name" IS NULL OR char_length("channel_profiles"."call_name") <= 40)
);
--> statement-breakpoint
CREATE TABLE "invite_names" (
	"invite_id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "invite_names_name_check" CHECK (char_length("invite_names"."name") <= 24)
);
--> statement-breakpoint
CREATE TABLE "portal_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"start_hash" text NOT NULL,
	"ref_hash" text,
	"watch_hash" text,
	"number_hash" text,
	"market" text,
	"country" text,
	"intent" text DEFAULT 'join' NOT NULL,
	"call_name" text,
	"timezone" text,
	"languages" text[],
	"device" text,
	"invite_hash" text,
	"terms_version" text,
	"consent_wording" text,
	"age_attested" boolean DEFAULT false NOT NULL,
	"taps" integer,
	"viewed_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"claimed_channel" text,
	"claimed_subject" text,
	"claimed_at" timestamp (3) with time zone,
	"bound_at" timestamp (3) with time zone,
	"bound_channel" text,
	"bound_subject" text,
	"outcome" text,
	CONSTRAINT "portal_sessions_start_hash_unique" UNIQUE("start_hash"),
	CONSTRAINT "portal_sessions_ref_hash_unique" UNIQUE("ref_hash"),
	CONSTRAINT "portal_sessions_watch_hash_unique" UNIQUE("watch_hash"),
	CONSTRAINT "portal_sessions_expiry_check" CHECK ("portal_sessions"."expires_at" > "portal_sessions"."created_at"),
	CONSTRAINT "portal_sessions_device_check" CHECK ("portal_sessions"."device" IS NULL OR "portal_sessions"."device" IN ('ios', 'android', 'mac', 'windows', 'linux', 'other')),
	CONSTRAINT "portal_sessions_wording_check" CHECK ("portal_sessions"."consent_wording" IS NULL OR "portal_sessions"."consent_wording" ~ '^[a-f0-9]{16}$'),
	CONSTRAINT "portal_sessions_name_check" CHECK ("portal_sessions"."call_name" IS NULL OR char_length("portal_sessions"."call_name") <= 40),
	CONSTRAINT "portal_sessions_country_check" CHECK ("portal_sessions"."country" IS NULL OR "portal_sessions"."country" ~ '^[A-Z]{2}$')
);
--> statement-breakpoint
CREATE TABLE "work_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tag" text NOT NULL,
	"kind" text NOT NULL,
	"user_id" text NOT NULL,
	"scope_user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"market" text NOT NULL,
	"subject_hash" text NOT NULL,
	"provider" text NOT NULL,
	"card" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"provider_draft_id" text,
	"thread_id" text,
	"in_reply_to" text,
	"to" text[] NOT NULL,
	"cc" text[] NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"card_row" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp (3) with time zone,
	"expires_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_style_notes" (
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"learning" text DEFAULT 'on' NOT NULL,
	"note" jsonb,
	"learnt_from" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_style_notes_user_id_provider_pk" PRIMARY KEY("user_id","provider"),
	CONSTRAINT "work_style_notes_learning_check" CHECK ("work_style_notes"."learning" IN ('on', 'off'))
);
--> statement-breakpoint
ALTER TABLE "living_messages" DROP CONSTRAINT "living_messages_kind_check";--> statement-breakpoint
ALTER TABLE "monitors" DROP CONSTRAINT "monitors_kind_check";--> statement-breakpoint
ALTER TABLE "monitors" DROP CONSTRAINT "monitors_status_check";--> statement-breakpoint
ALTER TABLE "purchases" DROP CONSTRAINT "purchases_status_check";--> statement-breakpoint
ALTER TABLE "vault_items" DROP CONSTRAINT "vault_items_kind_check";--> statement-breakpoint
ALTER TABLE "made_files" ADD COLUMN "forgotten_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "board_states" ADD CONSTRAINT "board_states_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "send_holds" ADD CONSTRAINT "send_holds_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "errand_events" ADD CONSTRAINT "errand_events_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "errand_events" ADD CONSTRAINT "errand_events_errand_id_errands_id_fk" FOREIGN KEY ("errand_id") REFERENCES "public"."errands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "errand_messages" ADD CONSTRAINT "errand_messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "errand_messages" ADD CONSTRAINT "errand_messages_errand_id_errands_id_fk" FOREIGN KEY ("errand_id") REFERENCES "public"."errands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "errand_messages" ADD CONSTRAINT "errand_messages_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "errand_steps" ADD CONSTRAINT "errand_steps_errand_id_errands_id_fk" FOREIGN KEY ("errand_id") REFERENCES "public"."errands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "errands" ADD CONSTRAINT "errands_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_errand_id_errands_id_fk" FOREIGN KEY ("errand_id") REFERENCES "public"."errands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_sets" ADD CONSTRAINT "result_sets_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_sets" ADD CONSTRAINT "result_sets_errand_id_errands_id_fk" FOREIGN KEY ("errand_id") REFERENCES "public"."errands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_links" ADD CONSTRAINT "pay_links_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_profiles" ADD CONSTRAINT "channel_profiles_channel_external_id_channel_identities_channel_external_id_fk" FOREIGN KEY ("channel","external_id") REFERENCES "public"."channel_identities"("channel","external_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite_names" ADD CONSTRAINT "invite_names_invite_id_beta_invites_id_fk" FOREIGN KEY ("invite_id") REFERENCES "public"."beta_invites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_cards" ADD CONSTRAINT "work_cards_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_cards" ADD CONSTRAINT "work_cards_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_drafts" ADD CONSTRAINT "work_drafts_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_drafts" ADD CONSTRAINT "work_drafts_connection_fk" FOREIGN KEY ("user_id","provider") REFERENCES "public"."connector_accounts"("user_id","provider") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_style_notes" ADD CONSTRAINT "work_style_notes_connection_fk" FOREIGN KEY ("user_id","provider") REFERENCES "public"."connector_accounts"("user_id","provider") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "send_holds_open_idx" ON "send_holds" USING btree ("conversation_id","until") WHERE "send_holds"."status" = 'holding';--> statement-breakpoint
CREATE INDEX "send_holds_created_idx" ON "send_holds" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "errand_events_conversation_idx" ON "errand_events" USING btree ("conversation_id","code","at");--> statement-breakpoint
CREATE INDEX "errand_steps_task_idx" ON "errand_steps" USING btree ("task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "errands_handle_uidx" ON "errands" USING btree ("user_id","handle");--> statement-breakpoint
CREATE UNIQUE INDEX "errands_source_uidx" ON "errands" USING btree ("kind","source_id");--> statement-breakpoint
CREATE INDEX "errands_conversation_idx" ON "errands" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "errands_open_idx" ON "errands" USING btree ("user_id") WHERE "errands"."ended_at" IS NULL;--> statement-breakpoint
CREATE INDEX "offers_open_idx" ON "offers" USING btree ("conversation_id","created_at") WHERE "offers"."state" = 'open';--> statement-breakpoint
CREATE INDEX "offers_message_idx" ON "offers" USING btree ("conversation_id","message_key");--> statement-breakpoint
CREATE INDEX "offers_turn_idx" ON "offers" USING btree ("turn_key");--> statement-breakpoint
CREATE INDEX "offers_expires_idx" ON "offers" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "result_sets_conversation_idx" ON "result_sets" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "result_sets_expires_idx" ON "result_sets" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pay_links_token_hash_idx" ON "pay_links" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "pay_links_user_idx" ON "pay_links" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "pay_links_expires_idx" ON "pay_links" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "portal_sessions_expires_idx" ON "portal_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "portal_sessions_claimed_idx" ON "portal_sessions" USING btree ("claimed_subject");--> statement-breakpoint
CREATE UNIQUE INDEX "work_cards_tag_idx" ON "work_cards" USING btree ("conversation_id","tag");--> statement-breakpoint
CREATE INDEX "work_cards_conversation_idx" ON "work_cards" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "work_cards_expires_idx" ON "work_cards" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "work_drafts_conversation_idx" ON "work_drafts" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "work_drafts_expires_idx" ON "work_drafts" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "living_messages" ADD CONSTRAINT "living_messages_kind_check" CHECK ("living_messages"."kind" IN ('job', 'board', 'screen', 'checklist', 'work'));--> statement-breakpoint
ALTER TABLE "monitors" ADD CONSTRAINT "monitors_kind_check" CHECK ("monitors"."kind" in ('price', 'reply', 'calendar', 'page', 'filed', 'fare', 'slot', 'brief'));--> statement-breakpoint
ALTER TABLE "monitors" ADD CONSTRAINT "monitors_status_check" CHECK ("monitors"."status" in ('active', 'paused', 'done', 'stopped', 'expired', 'failed', 'waiting'));--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_status_check" CHECK ("purchases"."status" IN ('approved', 'starting', 'awaiting_wallet', 'handed_off', 'placed', 'paid', 'booked', 'held', 'failed', 'denied', 'expired', 'cancelled', 'return_requested'));--> statement-breakpoint
ALTER TABLE "vault_items" ADD CONSTRAINT "vault_items_kind_check" CHECK ("vault_items"."kind" IN ('login', 'address', 'contact', 'phone', 'identity', 'token', 'signin_session', 'totp'));