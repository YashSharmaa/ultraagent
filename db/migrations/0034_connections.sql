CREATE TABLE "connector_accounts" (
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"subject_hash" text NOT NULL,
	"market" text NOT NULL,
	"abilities" text[] NOT NULL,
	"sealed_key" text NOT NULL,
	"sealed_access" text NOT NULL,
	"sealed_refresh" text,
	"access_expires_at" timestamp (3) with time zone NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"organization_domain" text,
	"work_inbox_checked_at" timestamp (3) with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connector_accounts_user_id_provider_pk" PRIMARY KEY("user_id","provider"),
	CONSTRAINT "connector_accounts_status_check" CHECK ("connector_accounts"."status" IN ('active', 'lapsed'))
);
--> statement-breakpoint
CREATE TABLE "connector_attempts" (
	"link_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"subject_hash" text NOT NULL,
	"market" text NOT NULL,
	"abilities" text[] NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"opened_at" timestamp (3) with time zone,
	"state_hash" text,
	"sealed_verifier" text,
	"finished_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connector_attempts_state_hash_unique" UNIQUE("state_hash")
);
--> statement-breakpoint
CREATE TABLE "on_behalf_chats" (
	"channel" text NOT NULL,
	"connection_id" text NOT NULL,
	"chat_id" text NOT NULL,
	"owner_hash" text NOT NULL,
	"display_name" text NOT NULL,
	"last_incoming_at" timestamp (3) with time zone,
	"chosen_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "on_behalf_chats_channel_connection_id_chat_id_pk" PRIMARY KEY("channel","connection_id","chat_id")
);
--> statement-breakpoint
ALTER TABLE "connector_accounts" ADD CONSTRAINT "connector_accounts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_attempts" ADD CONSTRAINT "connector_attempts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connector_accounts_subject_idx" ON "connector_accounts" USING btree ("subject_hash");--> statement-breakpoint
CREATE INDEX "connector_attempts_expires_idx" ON "connector_attempts" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "on_behalf_chats_owner_idx" ON "on_behalf_chats" USING btree ("owner_hash");