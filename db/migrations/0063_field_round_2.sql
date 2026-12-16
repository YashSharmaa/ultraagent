CREATE TABLE "file_destinations" (
	"user_id" text PRIMARY KEY NOT NULL,
	"store" text DEFAULT 'auto' NOT NULL,
	"folder_id" text,
	"picker_folder_id" text,
	"picker_state_hash" text,
	"picker_until" timestamp (3) with time zone,
	"offered_at" timestamp (3) with time zone,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_destinations_picker_state_hash_unique" UNIQUE("picker_state_hash"),
	CONSTRAINT "file_destinations_store_check" CHECK ("file_destinations"."store" in ('auto', 'phone', 'google-drive', 'microsoft'))
);
--> statement-breakpoint
CREATE TABLE "brand_kits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"added_by_user_id" text NOT NULL,
	"kit" jsonb NOT NULL,
	"logo" text,
	"base_theme" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"invited_by_user_id" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_invites_role_check" CHECK ("team_invites"."role" in ('admin', 'member'))
);
--> statement-breakpoint
CREATE TABLE "team_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"ref" text NOT NULL,
	"store" text,
	"title" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_items_kind_check" CHECK ("team_items"."kind" in ('template', 'file', 'call-digest', 'tracker-row'))
);
--> statement-breakpoint
CREATE TABLE "team_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"yes_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "team_members_role_check" CHECK ("team_members"."role" in ('admin', 'member'))
);
--> statement-breakpoint
CREATE TABLE "teams" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"market" text NOT NULL,
	"created_by_user_id" text,
	"folder_ref" text,
	"tracker_ref" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "appointment_records" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"category" text NOT NULL,
	"status" text NOT NULL,
	"starts_local" text NOT NULL,
	"body" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointment_records_status_check" CHECK ("appointment_records"."status" IN ('confirmed', 'unclear', 'cancelled')),
	CONSTRAINT "appointment_records_category_check" CHECK ("appointment_records"."category" IN ('health', 'beauty', 'wellness', 'home'))
);
--> statement-breakpoint
CREATE TABLE "followed_orders" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"conversation_id" text,
	"store" text NOT NULL,
	"country" text NOT NULL,
	"order_id" text NOT NULL,
	"stage" text NOT NULL,
	"record" jsonb NOT NULL,
	"mail_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"mail_provider" text,
	"chases" integer DEFAULT 0 NOT NULL,
	"parcel_stage" text,
	"estimate" date,
	"look_for" text,
	"next_look_at" timestamp (3) with time zone,
	"warranty_until" date,
	"unclear_act" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "followed_orders_country_check" CHECK ("followed_orders"."country" IN ('US', 'AU', 'IN')),
	CONSTRAINT "followed_orders_look_check" CHECK (("followed_orders"."look_for" IS NULL) = ("followed_orders"."next_look_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "booking_records" DROP CONSTRAINT "booking_records_vertical_check";--> statement-breakpoint
ALTER TABLE "file_destinations" ADD CONSTRAINT "file_destinations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_kits" ADD CONSTRAINT "brand_kits_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_kits" ADD CONSTRAINT "brand_kits_added_by_user_id_user_id_fk" FOREIGN KEY ("added_by_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_invites" ADD CONSTRAINT "team_invites_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_invites" ADD CONSTRAINT "team_invites_invited_by_user_id_user_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_items" ADD CONSTRAINT "team_items_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_items" ADD CONSTRAINT "team_items_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment_records" ADD CONSTRAINT "appointment_records_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "followed_orders" ADD CONSTRAINT "followed_orders_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brand_kits_team_idx" ON "brand_kits" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "brand_kits_added_by_idx" ON "brand_kits" USING btree ("added_by_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_invites_code_idx" ON "team_invites" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "team_invites_team_idx" ON "team_invites" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "team_invites_expires_idx" ON "team_invites" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "team_items_team_idx" ON "team_items" USING btree ("team_id","created_at");--> statement-breakpoint
CREATE INDEX "team_items_user_idx" ON "team_items" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_items_ref_idx" ON "team_items" USING btree ("team_id","kind","ref");--> statement-breakpoint
CREATE UNIQUE INDEX "team_members_team_user_idx" ON "team_members" USING btree ("team_id","user_id");--> statement-breakpoint
CREATE INDEX "team_members_user_idx" ON "team_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "teams_created_by_idx" ON "teams" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "appointment_records_user_idx" ON "appointment_records" USING btree ("user_id","starts_local");--> statement-breakpoint
CREATE UNIQUE INDEX "followed_orders_user_store_order_idx" ON "followed_orders" USING btree ("user_id","store","order_id");--> statement-breakpoint
CREATE INDEX "followed_orders_next_look_idx" ON "followed_orders" USING btree ("next_look_at");--> statement-breakpoint
ALTER TABLE "booking_records" ADD CONSTRAINT "booking_records_vertical_check" CHECK ("booking_records"."vertical" IN ('table', 'flight', 'stay', 'event', 'food', 'grocery', 'ride'));