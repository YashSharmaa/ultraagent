CREATE TABLE "agent_mail_sent" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"tag" text NOT NULL,
	"recipients" jsonb NOT NULL,
	"subject" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "monitors" DROP CONSTRAINT "monitors_kind_check";--> statement-breakpoint
ALTER TABLE "agent_mail_sent" ADD CONSTRAINT "agent_mail_sent_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_mail_sent_tag_uidx" ON "agent_mail_sent" USING btree ("user_id","tag");--> statement-breakpoint
CREATE INDEX "agent_mail_sent_expiry_idx" ON "agent_mail_sent" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "monitors" ADD CONSTRAINT "monitors_kind_check" CHECK ("monitors"."kind" in ('price', 'reply', 'calendar', 'page', 'filed'));