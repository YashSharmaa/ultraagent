CREATE TABLE "web_grants" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"target" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"used_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "web_grants_target_check" CHECK ("web_grants"."target" LIKE '/%')
);
--> statement-breakpoint
ALTER TABLE "web_grants" ADD CONSTRAINT "web_grants_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "web_grants_expires_idx" ON "web_grants" USING btree ("expires_at");