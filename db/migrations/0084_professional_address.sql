-- A professional address (AMH3): an address someone changed away from still reaches them, through
-- the same reading gate, for 30 days, and nobody else may take it before then. It goes with them.
CREATE TABLE "agent_mail_old_addresses" (
	"local_part" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"receives_until" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_mail_old_addresses" ADD CONSTRAINT "agent_mail_old_addresses_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_mail_old_addresses_user_idx" ON "agent_mail_old_addresses" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "agent_mail_old_addresses_until_idx" ON "agent_mail_old_addresses" USING btree ("receives_until");