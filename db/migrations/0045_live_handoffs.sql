CREATE TABLE "live_handoffs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"browser_session_id" text NOT NULL,
	"task_id" uuid NOT NULL,
	"interaction_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"channel" text NOT NULL,
	"market" text NOT NULL,
	"reason" text NOT NULL,
	"state" text DEFAULT 'offered' NOT NULL,
	"surface" text,
	"device_hash" text,
	"extended" boolean DEFAULT false NOT NULL,
	"person_committed" boolean DEFAULT false NOT NULL,
	"fields_filled" integer DEFAULT 0 NOT NULL,
	"keep_signed_in" boolean DEFAULT false NOT NULL,
	"said" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"opened_at" timestamp (3) with time zone,
	"settled_at" timestamp (3) with time zone,
	"link_expires_at" timestamp (3) with time zone NOT NULL,
	"session_ends_at" timestamp (3) with time zone,
	"active_at" timestamp (3) with time zone,
	"dropped_at" timestamp (3) with time zone,
	"trace_id" text,
	CONSTRAINT "live_handoffs_settled_check" CHECK (("live_handoffs"."state" in ('offered', 'opened')) = ("live_handoffs"."settled_at" is null)),
	CONSTRAINT "live_handoffs_surface_check" CHECK ("live_handoffs"."surface" is null or "live_handoffs"."surface" in ('mini_app', 'web'))
);
--> statement-breakpoint
ALTER TABLE "vault_items" DROP CONSTRAINT "vault_items_kind_check";--> statement-breakpoint
ALTER TABLE "live_handoffs" ADD CONSTRAINT "live_handoffs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "live_handoffs_token_idx" ON "live_handoffs" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "live_handoffs_open_idx" ON "live_handoffs" USING btree ("state","link_expires_at") WHERE "live_handoffs"."state" in ('offered', 'opened');--> statement-breakpoint
CREATE INDEX "live_handoffs_task_idx" ON "live_handoffs" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "live_handoffs_user_idx" ON "live_handoffs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "live_handoffs_settled_idx" ON "live_handoffs" USING btree ("settled_at");--> statement-breakpoint
ALTER TABLE "vault_items" ADD CONSTRAINT "vault_items_kind_check" CHECK ("vault_items"."kind" IN ('login', 'address', 'contact', 'phone', 'identity', 'token', 'signin_session'));