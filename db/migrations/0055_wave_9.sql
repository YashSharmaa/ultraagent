CREATE TABLE "app_asks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"session_id" text NOT NULL,
	"interaction_id" text NOT NULL,
	"turn_key" text NOT NULL,
	"asked_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_deletions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"subject_hash" text NOT NULL,
	"market" text NOT NULL,
	"scope" text NOT NULL,
	"provider" text NOT NULL,
	"account" text,
	"requested_at" timestamp (3) with time zone NOT NULL,
	"deleted_here_at" timestamp (3) with time zone,
	"held" text DEFAULT 'no' NOT NULL,
	"vendor_step" text,
	"vendor_at" timestamp (3) with time zone,
	"counts" jsonb,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_deletions_scope_check" CHECK ("app_deletions"."scope" IN ('imported', 'disconnect'))
);
--> statement-breakpoint
CREATE TABLE "app_links" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"channel" text NOT NULL,
	"external_id" text NOT NULL,
	"market" text NOT NULL,
	"opening" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"used_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_menu_buttons" (
	"conversation_id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"origin" text,
	"state" text NOT NULL,
	"set_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "app_menu_buttons_state_check" CHECK ("app_menu_buttons"."state" IN ('set', 'reset', 'refused'))
);
--> statement-breakpoint
CREATE TABLE "app_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"user_id" text NOT NULL,
	"channel" text NOT NULL,
	"external_id" text NOT NULL,
	"subject_hash" text NOT NULL,
	"market" text NOT NULL,
	"via" text NOT NULL,
	"opening" text,
	"confirmed_at" timestamp (3) with time zone,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_sessions_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "app_sessions_via_check" CHECK ("app_sessions"."via" IN ('menu', 'link', 'code'))
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"market" text NOT NULL,
	"subject_hash" text NOT NULL,
	"number" text NOT NULL,
	"status" text DEFAULT 'made' NOT NULL,
	"currency" text NOT NULL,
	"client" jsonb NOT NULL,
	"seller" jsonb NOT NULL,
	"lines" jsonb NOT NULL,
	"taxes" jsonb NOT NULL,
	"subtotal_minor" bigint NOT NULL,
	"tax_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	"issued_on" date NOT NULL,
	"due_on" date NOT NULL,
	"paid_on" date,
	"made_file_id" text,
	"file_sha256" text,
	"chased" integer DEFAULT 0 NOT NULL,
	"next_chase_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "invoices_status_check" CHECK ("invoices"."status" IN ('made', 'sent', 'paid', 'cancelled')),
	CONSTRAINT "invoices_currency_check" CHECK ("invoices"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "invoices_total_check" CHECK ("invoices"."total_minor" = "invoices"."subtotal_minor" + "invoices"."tax_minor")
);
--> statement-breakpoint
CREATE TABLE "money_desks" (
	"user_id" text PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"market" text NOT NULL,
	"subject_hash" text NOT NULL,
	"on" boolean DEFAULT true NOT NULL,
	"card_week" date,
	"card" jsonb,
	"seller" jsonb,
	"next_invoice" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "money_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"market" text NOT NULL,
	"subject_hash" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"title" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"previous_minor" bigint,
	"day" date,
	"every_day" integer,
	"upi" text,
	"paid_day" date,
	"source" jsonb NOT NULL,
	"dedupe_key" text NOT NULL,
	"task_id" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "money_items_kind_check" CHECK ("money_items"."kind" IN ('spent', 'received', 'bill', 'payee', 'subscription', 'price_change')),
	CONSTRAINT "money_items_status_check" CHECK ("money_items"."status" IN ('open', 'paid', 'dismissed', 'stopped', 'cancel_asked', 'cancelled')),
	CONSTRAINT "money_items_amount_check" CHECK ("money_items"."amount_minor" >= 0),
	CONSTRAINT "money_items_currency_check" CHECK ("money_items"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "money_items_every_day_check" CHECK ("money_items"."every_day" IS NULL OR "money_items"."every_day" BETWEEN 1 AND 31)
);
--> statement-breakpoint
CREATE TABLE "trip_expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trip_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"made_file_id" uuid,
	"merchant" text,
	"amount_minor" bigint,
	"currency" text,
	"day" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trip_expenses_amount_check" CHECK (("trip_expenses"."amount_minor" IS NULL) = ("trip_expenses"."currency" IS NULL)),
	CONSTRAINT "trip_expenses_merchant_check" CHECK ("trip_expenses"."merchant" IS NULL OR char_length("trip_expenses"."merchant") <= 60)
);
--> statement-breakpoint
CREATE TABLE "trips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"channel" text NOT NULL,
	"subject_hash" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"source" text NOT NULL,
	"source_key" text NOT NULL,
	"title" text NOT NULL,
	"reference" text,
	"airline" text,
	"legs" jsonb NOT NULL,
	"zone" text NOT NULL,
	"starts_at" timestamp (3) with time zone NOT NULL,
	"ends_at" timestamp (3) with time zone NOT NULL,
	"every_minutes" integer DEFAULT 60 NOT NULL,
	"faster_agreed" boolean DEFAULT false NOT NULL,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"next_check_at" timestamp (3) with time zone,
	"lease_until" timestamp (3) with time zone,
	"group_id" uuid,
	"group_message_id" text,
	"group_held_at" timestamp (3) with time zone,
	"ended_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trips_status_check" CHECK ("trips"."status" IN ('offered', 'active', 'paused', 'done', 'cancelled')),
	CONSTRAINT "trips_source_check" CHECK ("trips"."source" IN ('forward', 'file', 'mail')),
	CONSTRAINT "trips_title_check" CHECK (char_length("trips"."title") between 1 and 120),
	CONSTRAINT "trips_reference_check" CHECK ("trips"."reference" IS NULL OR char_length("trips"."reference") <= 12),
	CONSTRAINT "trips_every_check" CHECK ("trips"."every_minutes" between 15 and 1440),
	CONSTRAINT "trips_faster_check" CHECK ("trips"."every_minutes" >= 60 OR "trips"."faster_agreed")
);
--> statement-breakpoint
CREATE TABLE "care_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"set_by_user_id" text NOT NULL,
	"link_id" uuid,
	"words" text NOT NULL,
	"at" text NOT NULL,
	"days" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"zone" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"next_due_at" timestamp (3) with time zone NOT NULL,
	"occurrence_due_at" timestamp (3) with time zone,
	"occurrence_sent_at" timestamp (3) with time zone,
	"occurrence_done_at" timestamp (3) with time zone,
	"snoozed_until" timestamp (3) with time zone,
	"snoozes" integer DEFAULT 0 NOT NULL,
	"occurrence_escalated_at" timestamp (3) with time zone,
	"occurrence_provider_message_id" text,
	"lease_until" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "care_reminders_status_check" CHECK ("care_reminders"."status" in ('active', 'stopped')),
	CONSTRAINT "care_reminders_at_check" CHECK ("care_reminders"."at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);
--> statement-breakpoint
CREATE TABLE "care_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"simple_mode" boolean DEFAULT false NOT NULL,
	"language" text DEFAULT 'en' NOT NULL,
	"changed_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "circle_asks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"link_id" uuid NOT NULL,
	"asker_user_id" text NOT NULL,
	"answerer_user_id" text NOT NULL,
	"asker_conversation_id" uuid NOT NULL,
	"answerer_conversation_id" uuid NOT NULL,
	"state" text DEFAULT 'asked' NOT NULL,
	"binding" text NOT NULL,
	"payee" text,
	"what" text,
	"amount_minor" bigint,
	"currency" text,
	"cap_minor" bigint,
	"starts_at" timestamp (3) with time zone,
	"minutes" integer,
	"title" text,
	"both_seen" boolean,
	"event_id" text,
	"question_key" text,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"answered_at" timestamp (3) with time zone,
	"used_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "circle_asks_kind_check" CHECK ("circle_asks"."kind" in ('spend', 'time')),
	CONSTRAINT "circle_asks_state_check" CHECK ("circle_asks"."state" in ('asked', 'approved', 'declined', 'other', 'expired', 'used', 'booked')),
	CONSTRAINT "circle_asks_spend_check" CHECK ("circle_asks"."kind" <> 'spend' or ("circle_asks"."amount_minor" is not null and "circle_asks"."currency" is not null and "circle_asks"."payee" is not null)),
	CONSTRAINT "circle_asks_time_check" CHECK ("circle_asks"."kind" <> 'time' or ("circle_asks"."starts_at" is not null and "circle_asks"."minutes" is not null))
);
--> statement-breakpoint
CREATE TABLE "circle_eta_watches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"viewer_user_id" text NOT NULL,
	"link_id" uuid NOT NULL,
	"place_name" text NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"within_minutes" integer NOT NULL,
	"mode" text DEFAULT 'drive' NOT NULL,
	"fired_at" timestamp (3) with time zone,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "circle_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code_hash" text NOT NULL,
	"inviter_user_id" text NOT NULL,
	"inviter_conversation_id" uuid NOT NULL,
	"market" text NOT NULL,
	"called" text NOT NULL,
	"inviter_name" text NOT NULL,
	"relation" text NOT NULL,
	"asks" jsonb NOT NULL,
	"kept" jsonb NOT NULL,
	"language" text DEFAULT 'en' NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"joiner_user_id" text,
	"joiner_conversation_id" uuid,
	"joiner_shown" text,
	"card_provider_message_id" text,
	"question_key" text,
	"link_id" uuid,
	"held_by_subject" text,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "circle_invites_state_check" CHECK ("circle_invites"."state" in ('waiting', 'presented', 'confirming', 'joined', 'declined', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "circle_lines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "circle_lines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"subject_user_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_key" text NOT NULL,
	"sent_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "circle_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pair_key" text NOT NULL,
	"a_user_id" text NOT NULL,
	"b_user_id" text NOT NULL,
	"a_calls_b" text NOT NULL,
	"b_calls_a" text NOT NULL,
	"relation" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "circle_pending" (
	"key" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"about_user_id" text,
	"text" text NOT NULL,
	"buttons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"due_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "circle_scopes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"link_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"subject_user_id" text NOT NULL,
	"viewer_user_id" text NOT NULL,
	"subject_yes_at" timestamp (3) with time zone,
	"viewer_yes_at" timestamp (3) with time zone,
	"cap_minor" bigint,
	"currency" text,
	"window_minutes" integer,
	"asked_by_user_id" text,
	"ask_key" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "circle_scopes_scope_check" CHECK ("circle_scopes"."scope" in ('free_busy', 'eta', 'care_reminders', 'escalate', 'scam_alerts', 'spend_approval')),
	CONSTRAINT "circle_scopes_two_people_check" CHECK ("circle_scopes"."subject_user_id" <> "circle_scopes"."viewer_user_id"),
	CONSTRAINT "circle_scopes_cap_check" CHECK (("circle_scopes"."scope" = 'spend_approval') = ("circle_scopes"."cap_minor" is not null and "circle_scopes"."currency" is not null))
);
--> statement-breakpoint
ALTER TABLE "errands" DROP CONSTRAINT "errands_kind_check";--> statement-breakpoint
ALTER TABLE "living_messages" DROP CONSTRAINT "living_messages_kind_check";--> statement-breakpoint
ALTER TABLE "monitors" DROP CONSTRAINT "monitors_kind_check";--> statement-breakpoint
ALTER TABLE "connector_accounts" ADD COLUMN "account" text DEFAULT 'primary' NOT NULL;--> statement-breakpoint
ALTER TABLE "connector_accounts" ADD COLUMN "account_key" text;--> statement-breakpoint
ALTER TABLE "connector_accounts" ADD COLUMN "preferred_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "connector_attempts" ADD COLUMN "account" text;--> statement-breakpoint
ALTER TABLE "app_asks" ADD CONSTRAINT "app_asks_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_deletions" ADD CONSTRAINT "app_deletions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_links" ADD CONSTRAINT "app_links_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_menu_buttons" ADD CONSTRAINT "app_menu_buttons_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_sessions" ADD CONSTRAINT "app_sessions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "money_desks" ADD CONSTRAINT "money_desks_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "money_desks" ADD CONSTRAINT "money_desks_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "money_items" ADD CONSTRAINT "money_items_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "money_items" ADD CONSTRAINT "money_items_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_expenses" ADD CONSTRAINT "trip_expenses_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_expenses" ADD CONSTRAINT "trip_expenses_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_expenses" ADD CONSTRAINT "trip_expenses_made_file_id_made_files_id_fk" FOREIGN KEY ("made_file_id") REFERENCES "public"."made_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_group_id_group_chats_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."group_chats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "care_reminders" ADD CONSTRAINT "care_reminders_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "care_reminders" ADD CONSTRAINT "care_reminders_set_by_user_id_user_id_fk" FOREIGN KEY ("set_by_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "care_reminders" ADD CONSTRAINT "care_reminders_link_id_circle_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."circle_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "care_settings" ADD CONSTRAINT "care_settings_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_asks" ADD CONSTRAINT "circle_asks_link_id_circle_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."circle_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_asks" ADD CONSTRAINT "circle_asks_asker_user_id_user_id_fk" FOREIGN KEY ("asker_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_asks" ADD CONSTRAINT "circle_asks_answerer_user_id_user_id_fk" FOREIGN KEY ("answerer_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_asks" ADD CONSTRAINT "circle_asks_asker_conversation_id_conversations_id_fk" FOREIGN KEY ("asker_conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_asks" ADD CONSTRAINT "circle_asks_answerer_conversation_id_conversations_id_fk" FOREIGN KEY ("answerer_conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_eta_watches" ADD CONSTRAINT "circle_eta_watches_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_eta_watches" ADD CONSTRAINT "circle_eta_watches_viewer_user_id_user_id_fk" FOREIGN KEY ("viewer_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_eta_watches" ADD CONSTRAINT "circle_eta_watches_link_id_circle_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."circle_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_invites" ADD CONSTRAINT "circle_invites_inviter_user_id_user_id_fk" FOREIGN KEY ("inviter_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_invites" ADD CONSTRAINT "circle_invites_inviter_conversation_id_conversations_id_fk" FOREIGN KEY ("inviter_conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_invites" ADD CONSTRAINT "circle_invites_joiner_user_id_user_id_fk" FOREIGN KEY ("joiner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_invites" ADD CONSTRAINT "circle_invites_joiner_conversation_id_conversations_id_fk" FOREIGN KEY ("joiner_conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_lines" ADD CONSTRAINT "circle_lines_subject_user_id_user_id_fk" FOREIGN KEY ("subject_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_lines" ADD CONSTRAINT "circle_lines_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_links" ADD CONSTRAINT "circle_links_a_user_id_user_id_fk" FOREIGN KEY ("a_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_links" ADD CONSTRAINT "circle_links_b_user_id_user_id_fk" FOREIGN KEY ("b_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_pending" ADD CONSTRAINT "circle_pending_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_pending" ADD CONSTRAINT "circle_pending_about_user_id_user_id_fk" FOREIGN KEY ("about_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_scopes" ADD CONSTRAINT "circle_scopes_link_id_circle_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."circle_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_scopes" ADD CONSTRAINT "circle_scopes_subject_user_id_user_id_fk" FOREIGN KEY ("subject_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_scopes" ADD CONSTRAINT "circle_scopes_viewer_user_id_user_id_fk" FOREIGN KEY ("viewer_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_asks_interaction_idx" ON "app_asks" USING btree ("session_id","interaction_id");--> statement-breakpoint
CREATE INDEX "app_asks_user_idx" ON "app_asks" USING btree ("user_id","asked_at");--> statement-breakpoint
CREATE INDEX "app_deletions_user_idx" ON "app_deletions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "app_deletions_requested_idx" ON "app_deletions" USING btree ("requested_at");--> statement-breakpoint
CREATE INDEX "app_links_user_idx" ON "app_links" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "app_links_expires_idx" ON "app_links" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "app_menu_buttons_user_idx" ON "app_menu_buttons" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "app_sessions_user_idx" ON "app_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "app_sessions_expires_idx" ON "app_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_user_number_idx" ON "invoices" USING btree ("user_id","number");--> statement-breakpoint
CREATE INDEX "invoices_user_status_idx" ON "invoices" USING btree ("user_id","status","due_on");--> statement-breakpoint
CREATE INDEX "invoices_next_chase_idx" ON "invoices" USING btree ("next_chase_at") WHERE "invoices"."next_chase_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "invoices_expires_idx" ON "invoices" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "money_items_user_dedupe_idx" ON "money_items" USING btree ("user_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "money_items_user_kind_idx" ON "money_items" USING btree ("user_id","kind","status");--> statement-breakpoint
CREATE INDEX "money_items_expires_idx" ON "money_items" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "trip_expenses_trip_idx" ON "trip_expenses" USING btree ("trip_id","created_at");--> statement-breakpoint
CREATE INDEX "trip_expenses_conversation_idx" ON "trip_expenses" USING btree ("conversation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "trips_source_uidx" ON "trips" USING btree ("user_id","source_key");--> statement-breakpoint
CREATE INDEX "trips_conversation_idx" ON "trips" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "trips_due_idx" ON "trips" USING btree ("next_check_at") WHERE "trips"."status" IN ('active', 'offered');--> statement-breakpoint
CREATE INDEX "trips_group_idx" ON "trips" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "care_reminders_due_idx" ON "care_reminders" USING btree ("status","next_due_at");--> statement-breakpoint
CREATE INDEX "care_reminders_snoozed_idx" ON "care_reminders" USING btree ("snoozed_until");--> statement-breakpoint
CREATE INDEX "care_reminders_user_idx" ON "care_reminders" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "circle_asks_asker_idx" ON "circle_asks" USING btree ("asker_user_id","kind","state");--> statement-breakpoint
CREATE INDEX "circle_asks_expires_idx" ON "circle_asks" USING btree ("state","expires_at");--> statement-breakpoint
CREATE INDEX "circle_eta_watches_user_idx" ON "circle_eta_watches" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "circle_eta_watches_expires_idx" ON "circle_eta_watches" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "circle_invites_code_idx" ON "circle_invites" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "circle_invites_held_idx" ON "circle_invites" USING btree ("held_by_subject");--> statement-breakpoint
CREATE INDEX "circle_invites_inviter_idx" ON "circle_invites" USING btree ("inviter_user_id","state");--> statement-breakpoint
CREATE INDEX "circle_invites_expires_idx" ON "circle_invites" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "circle_lines_subject_idx" ON "circle_lines" USING btree ("subject_user_id");--> statement-breakpoint
CREATE INDEX "circle_lines_sent_idx" ON "circle_lines" USING btree ("sent_at");--> statement-breakpoint
CREATE UNIQUE INDEX "circle_links_pair_idx" ON "circle_links" USING btree ("pair_key");--> statement-breakpoint
CREATE INDEX "circle_links_a_idx" ON "circle_links" USING btree ("a_user_id");--> statement-breakpoint
CREATE INDEX "circle_links_b_idx" ON "circle_links" USING btree ("b_user_id");--> statement-breakpoint
CREATE INDEX "circle_pending_due_idx" ON "circle_pending" USING btree ("due_at");--> statement-breakpoint
CREATE UNIQUE INDEX "circle_scopes_one_idx" ON "circle_scopes" USING btree ("link_id","scope","subject_user_id");--> statement-breakpoint
CREATE INDEX "circle_scopes_subject_idx" ON "circle_scopes" USING btree ("subject_user_id","scope");--> statement-breakpoint
CREATE INDEX "circle_scopes_viewer_idx" ON "circle_scopes" USING btree ("viewer_user_id","scope");--> statement-breakpoint
CREATE UNIQUE INDEX "connector_accounts_account_key_idx" ON "connector_accounts" USING btree ("user_id","account_key");--> statement-breakpoint
ALTER TABLE "connector_accounts" ADD CONSTRAINT "connector_accounts_account_check" CHECK ("connector_accounts"."account" ~ '^[a-z0-9][a-z0-9-]{0,23}$');--> statement-breakpoint
ALTER TABLE "errands" ADD CONSTRAINT "errands_kind_check" CHECK ("errands"."kind" IN ('job', 'watch', 'routine', 'reminder', 'loop', 'chain', 'automation', 'trip'));--> statement-breakpoint
ALTER TABLE "living_messages" ADD CONSTRAINT "living_messages_kind_check" CHECK ("living_messages"."kind" IN ('job', 'board', 'screen', 'checklist', 'work', 'automation', 'trip'));--> statement-breakpoint
ALTER TABLE "monitors" ADD CONSTRAINT "monitors_kind_check" CHECK ("monitors"."kind" in ('price', 'reply', 'calendar', 'page', 'filed', 'fare', 'slot', 'brief', 'place', 'unconfirmed'));