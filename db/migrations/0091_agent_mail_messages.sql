-- A mail the person wrote to their own address and that became a message from them (EMC1 to EMC8):
-- one row a mail, for the rate limit and so a redelivery is one message. The address its answer
-- goes back to and the mail's own id are kept only until the answer goes, or a day on, when the
-- sweep deletes the row. It goes with the person.
CREATE TABLE "agent_mail_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"source_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"provider_event_id" text NOT NULL,
	"reply_to" text,
	"message_id" text,
	"references" jsonb,
	"subject" text NOT NULL,
	"answered_at" timestamp (3) with time zone,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_mail_messages" ADD CONSTRAINT "agent_mail_messages_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_mail_messages_source_uidx" ON "agent_mail_messages" USING btree ("user_id","source_id");--> statement-breakpoint
CREATE INDEX "agent_mail_messages_user_idx" ON "agent_mail_messages" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_mail_messages_open_idx" ON "agent_mail_messages" USING btree ("conversation_id") WHERE "agent_mail_messages"."answered_at" IS NULL;--> statement-breakpoint
CREATE INDEX "agent_mail_messages_expiry_idx" ON "agent_mail_messages" USING btree ("expires_at");--> statement-breakpoint
-- An address on their list writes to their agent as them only once they said yes to that in their
-- own chat (EMC14): every address listed before stays one to forward from, until they say it again.
ALTER TABLE "agent_mail_senders" ADD COLUMN "writes_at" timestamp (3) with time zone;