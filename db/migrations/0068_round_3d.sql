CREATE TABLE "vendor_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vendor" text NOT NULL,
	"kind" text NOT NULL,
	"ref" text,
	"place" text NOT NULL,
	"made_at" timestamp (3) with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_try_at" timestamp (3) with time zone NOT NULL,
	"last_outcome" text,
	"cleared_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_items_vendor_kind_ref" ON "vendor_items" USING btree ("vendor","kind","ref");--> statement-breakpoint
CREATE INDEX "vendor_items_due" ON "vendor_items" USING btree ("cleared_at","next_try_at");