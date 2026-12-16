ALTER TABLE "purchases" ADD COLUMN "fees" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "refund_terms" text;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "cancel_by" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "merchant_contact" text;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "buyer" jsonb;