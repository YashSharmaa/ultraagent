-- Other apps, through the connection service behind the `apps` port (the apps round, CMCMPCONN1
-- to CMCMPCONN4): one link per app per person, and the accounts the service made for them, held
-- until the code from the owner's chat, `deleting` from the moment anyone asks them to go until
-- the service has answered, and then gone. A held app's code waits in `link_confirmations` as a
-- third kind, `app`, under the account row's own id. New tables only, and one check widened:
-- nothing kept before this changes.
CREATE TABLE "app_connect_attempts" (
	"link_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"subject_hash" text NOT NULL,
	"market" text NOT NULL,
	"app" text NOT NULL,
	"connect_kind" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"opened_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"owner_ref" text NOT NULL,
	"subject_hash" text,
	"market" text NOT NULL,
	"app" text NOT NULL,
	"sealed_account" text NOT NULL,
	"connect_kind" text NOT NULL,
	"state" text NOT NULL,
	"sealed_shown_as" text,
	"cookie_hash" text,
	"hold_until" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"activated_at" timestamp (3) with time zone,
	"delete_asked_at" timestamp (3) with time zone,
	"delete_attempts" integer DEFAULT 0 NOT NULL,
	"next_try_at" timestamp (3) with time zone,
	CONSTRAINT "app_connections_state_check" CHECK ("app_connections"."state" IN ('held', 'active', 'reconnect', 'deleting')),
	CONSTRAINT "app_connections_kind_check" CHECK ("app_connections"."connect_kind" IN ('key', 'oauth-own', 'oauth-managed')),
	CONSTRAINT "app_connections_app_check" CHECK ("app_connections"."app" ~ '^[a-z0-9][a-z0-9_]{0,63}$')
);
--> statement-breakpoint
ALTER TABLE "link_confirmations" DROP CONSTRAINT "link_confirmations_kind_check";--> statement-breakpoint
ALTER TABLE "app_connect_attempts" ADD CONSTRAINT "app_connect_attempts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_connections" ADD CONSTRAINT "app_connections_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_connect_attempts_expires_idx" ON "app_connect_attempts" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "app_connections_one_per_app" ON "app_connections" USING btree ("user_id","app") WHERE "app_connections"."state" <> 'deleting';--> statement-breakpoint
CREATE INDEX "app_connections_due_idx" ON "app_connections" USING btree ("state","next_try_at");--> statement-breakpoint
CREATE INDEX "app_connections_owner_idx" ON "app_connections" USING btree ("owner_ref");--> statement-breakpoint
ALTER TABLE "link_confirmations" ADD CONSTRAINT "link_confirmations_kind_check" CHECK ("link_confirmations"."kind" IN ('connector', 'vault', 'app'));