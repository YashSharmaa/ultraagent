CREATE TABLE "at_name_tries" (
	"user_id" text PRIMARY KEY NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"since" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "at_names" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"skeleton" text NOT NULL,
	"set_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"freed_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "circle_blocks" (
	"user_id" text NOT NULL,
	"other_user_id" text NOT NULL,
	"kind" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "circle_blocks_user_id_other_user_id_kind_pk" PRIMARY KEY("user_id","other_user_id","kind"),
	CONSTRAINT "circle_blocks_kind_check" CHECK ("circle_blocks"."kind" in ('block', 'mute', 'not_now')),
	CONSTRAINT "circle_blocks_two_people_check" CHECK ("circle_blocks"."user_id" <> "circle_blocks"."other_user_id")
);
--> statement-breakpoint
CREATE TABLE "circle_list_members" (
	"list_id" uuid NOT NULL,
	"member_user_id" text NOT NULL,
	"state" text DEFAULT 'invited' NOT NULL,
	"muted_at" timestamp (3) with time zone,
	"card_key" text,
	"invited_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"joined_at" timestamp (3) with time zone,
	CONSTRAINT "circle_list_members_list_id_member_user_id_pk" PRIMARY KEY("list_id","member_user_id"),
	CONSTRAINT "circle_list_members_state_check" CHECK ("circle_list_members"."state" in ('invited', 'in'))
);
--> statement-breakpoint
CREATE TABLE "circle_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" text NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "circle_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"from_user_id" text NOT NULL,
	"to_user_id" text,
	"name_key" text,
	"shown" text NOT NULL,
	"list_id" uuid,
	"state" text DEFAULT 'open' NOT NULL,
	"card_key" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp (3) with time zone,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"told_at" timestamp (3) with time zone,
	CONSTRAINT "circle_requests_state_check" CHECK ("circle_requests"."state" in ('open', 'accepted', 'not_now', 'blocked', 'lapsed', 'void'))
);
--> statement-breakpoint
CREATE TABLE "circle_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sender_user_id" text NOT NULL,
	"receiver_user_id" text NOT NULL,
	"list_id" uuid,
	"receiver_conversation_id" uuid NOT NULL,
	"message_key" text NOT NULL,
	"thing_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"made_file_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"kind" text NOT NULL,
	"screen" text DEFAULT 'unscreened' NOT NULL,
	"caution" boolean DEFAULT false NOT NULL,
	"sent_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "circle_messages_kind_check" CHECK ("circle_messages"."kind" in ('text', 'gif', 'picture', 'audio', 'video', 'file', 'made')),
	CONSTRAINT "circle_messages_screen_check" CHECK ("circle_messages"."screen" in ('clean', 'injected', 'unscreened'))
);
--> statement-breakpoint
ALTER TABLE "circle_scopes" DROP CONSTRAINT "circle_scopes_scope_check";--> statement-breakpoint
ALTER TABLE "made_files" ADD COLUMN "received_from_user_id" text;--> statement-breakpoint
ALTER TABLE "circle_pending" ADD COLUMN "things" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "circle_pending" ADD COLUMN "quiet" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "at_name_tries" ADD CONSTRAINT "at_name_tries_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "at_names" ADD CONSTRAINT "at_names_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_blocks" ADD CONSTRAINT "circle_blocks_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_blocks" ADD CONSTRAINT "circle_blocks_other_user_id_user_id_fk" FOREIGN KEY ("other_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_list_members" ADD CONSTRAINT "circle_list_members_list_id_circle_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."circle_lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_list_members" ADD CONSTRAINT "circle_list_members_member_user_id_user_id_fk" FOREIGN KEY ("member_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_lists" ADD CONSTRAINT "circle_lists_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_requests" ADD CONSTRAINT "circle_requests_from_user_id_user_id_fk" FOREIGN KEY ("from_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_requests" ADD CONSTRAINT "circle_requests_to_user_id_user_id_fk" FOREIGN KEY ("to_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_requests" ADD CONSTRAINT "circle_requests_list_id_circle_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."circle_lists"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_messages" ADD CONSTRAINT "circle_messages_sender_user_id_user_id_fk" FOREIGN KEY ("sender_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_messages" ADD CONSTRAINT "circle_messages_receiver_user_id_user_id_fk" FOREIGN KEY ("receiver_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_messages" ADD CONSTRAINT "circle_messages_list_id_circle_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."circle_lists"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_messages" ADD CONSTRAINT "circle_messages_receiver_conversation_id_conversations_id_fk" FOREIGN KEY ("receiver_conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "at_names_key_idx" ON "at_names" USING btree ("name_key");--> statement-breakpoint
CREATE UNIQUE INDEX "at_names_skeleton_idx" ON "at_names" USING btree ("skeleton");--> statement-breakpoint
CREATE UNIQUE INDEX "at_names_owner_idx" ON "at_names" USING btree ("user_id") WHERE "at_names"."user_id" is not null and "at_names"."freed_at" is null;--> statement-breakpoint
CREATE INDEX "at_names_freed_idx" ON "at_names" USING btree ("freed_at");--> statement-breakpoint
CREATE INDEX "circle_blocks_other_idx" ON "circle_blocks" USING btree ("other_user_id");--> statement-breakpoint
CREATE INDEX "circle_list_members_member_idx" ON "circle_list_members" USING btree ("member_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "circle_lists_owner_name_idx" ON "circle_lists" USING btree ("owner_user_id","name_key");--> statement-breakpoint
CREATE INDEX "circle_requests_to_idx" ON "circle_requests" USING btree ("to_user_id","state");--> statement-breakpoint
CREATE INDEX "circle_requests_from_idx" ON "circle_requests" USING btree ("from_user_id","created_at");--> statement-breakpoint
CREATE INDEX "circle_requests_expires_idx" ON "circle_requests" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "circle_messages_key_idx" ON "circle_messages" USING btree ("message_key");--> statement-breakpoint
CREATE INDEX "circle_messages_receiver_idx" ON "circle_messages" USING btree ("receiver_conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "circle_messages_pair_idx" ON "circle_messages" USING btree ("sender_user_id","receiver_user_id","created_at");--> statement-breakpoint
ALTER TABLE "made_files" ADD CONSTRAINT "made_files_received_from_user_id_user_id_fk" FOREIGN KEY ("received_from_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_scopes" ADD CONSTRAINT "circle_scopes_scope_check" CHECK ("circle_scopes"."scope" in ('free_busy', 'eta', 'care_reminders', 'escalate', 'scam_alerts', 'spend_approval', 'messages'));