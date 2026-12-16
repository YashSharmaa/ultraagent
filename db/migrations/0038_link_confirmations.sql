CREATE TABLE "link_confirmations" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"misses" integer DEFAULT 0 NOT NULL,
	"confirmed_at" timestamp (3) with time zone,
	"session_id" text,
	"provider" text,
	"subject_hash" text,
	"market" text,
	"sealed_grant" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "link_confirmations_kind_check" CHECK ("link_confirmations"."kind" IN ('connector', 'vault'))
);
--> statement-breakpoint
ALTER TABLE "link_confirmations" ADD CONSTRAINT "link_confirmations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_confirmations" ADD CONSTRAINT "link_confirmations_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "link_confirmations_user_idx" ON "link_confirmations" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "link_confirmations_session_idx" ON "link_confirmations" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "link_confirmations_expires_idx" ON "link_confirmations" USING btree ("expires_at");