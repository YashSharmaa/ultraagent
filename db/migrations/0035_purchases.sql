CREATE TABLE "purchases" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"kind" text NOT NULL,
	"rail" text NOT NULL,
	"mode" text NOT NULL,
	"merchant_origin" text NOT NULL,
	"merchant_name" text NOT NULL,
	"items" jsonb NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"approval_hash" text NOT NULL,
	"status" text NOT NULL,
	"rail_ref" text,
	"order_id" text,
	"reference" text,
	"order_url" text,
	"returns_url" text,
	"pay_by" timestamp (3) with time zone,
	"travel_kind" text,
	"travel_from" date,
	"travel_to" date,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchases_status_check" CHECK ("purchases"."status" IN ('approved', 'awaiting_wallet', 'handed_off', 'paid', 'booked', 'held', 'failed', 'denied', 'expired', 'cancelled', 'return_requested')),
	CONSTRAINT "purchases_kind_check" CHECK ("purchases"."kind" IN ('purchase', 'booking')),
	CONSTRAINT "purchases_amount_check" CHECK ("purchases"."amount_minor" >= 0),
	CONSTRAINT "purchases_currency_check" CHECK ("purchases"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "spend_limits" (
	"user_id" text PRIMARY KEY NOT NULL,
	"currency" text NOT NULL,
	"per_purchase_minor" bigint,
	"daily_minor" bigint,
	"thirty_day_minor" bigint,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "spend_limits_currency_check" CHECK ("spend_limits"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spend_limits" ADD CONSTRAINT "spend_limits_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "purchases_approval_hash_idx" ON "purchases" USING btree ("approval_hash");--> statement-breakpoint
CREATE INDEX "purchases_user_created_idx" ON "purchases" USING btree ("user_id","created_at");