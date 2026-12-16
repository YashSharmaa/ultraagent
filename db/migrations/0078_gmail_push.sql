-- A watch on a connected mailbox's inbox, for Gmail's push (GPU6): a keyed hash of its address,
-- Gmail's change counter, when the watch ends and the per-mailbox debounce. No message and no address.
CREATE TABLE "mail_push_watches" (
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"address_hash" text NOT NULL,
	"market" text NOT NULL,
	"history_id" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"renewed_at" timestamp (3) with time zone NOT NULL,
	"pinged_at" timestamp (3) with time zone,
	"looked_at" timestamp (3) with time zone,
	"look_owed" boolean DEFAULT false NOT NULL,
	"looks_hour_start" timestamp (3) with time zone,
	"looks_in_hour" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_push_watches_user_id_provider_pk" PRIMARY KEY("user_id","provider")
);

--> statement-breakpoint
ALTER TABLE "mail_push_watches" ADD CONSTRAINT "mail_push_watches_user_id_provider_connector_accounts_user_id_provider_fk" FOREIGN KEY ("user_id","provider") REFERENCES "public"."connector_accounts"("user_id","provider") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "mail_push_watches_address_idx" ON "mail_push_watches" USING btree ("address_hash");
--> statement-breakpoint
CREATE INDEX "mail_push_watches_expires_idx" ON "mail_push_watches" USING btree ("expires_at");
