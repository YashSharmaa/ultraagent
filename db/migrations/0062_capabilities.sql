CREATE TABLE "booking_attempts" (
	"key" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"state" text NOT NULL,
	"record_id" text,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_attempts_state_check" CHECK ("booking_attempts"."state" IN ('started', 'pressed', 'settled'))
);
--> statement-breakpoint
CREATE TABLE "booking_records" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"vertical" text NOT NULL,
	"status" text NOT NULL,
	"starts_local" text NOT NULL,
	"body" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_records_vertical_check" CHECK ("booking_records"."vertical" IN ('table', 'flight', 'stay', 'event'))
);
--> statement-breakpoint
CREATE TABLE "travel_bookings" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"partner" text NOT NULL,
	"status" text NOT NULL,
	"body" jsonb NOT NULL,
	"sealed_handle" text,
	"keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pay_ledger" (
	"idempotency_key" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"mandate_id" text,
	"refund_of" text,
	"state" text NOT NULL,
	"body" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pay_mandates" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"status" text NOT NULL,
	"terms_hash" text NOT NULL,
	"body" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pay_records" (
	"hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"seq" bigint NOT NULL,
	"key_id" text NOT NULL,
	"signature" text NOT NULL,
	"record" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_record_id_booking_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."booking_records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_records" ADD CONSTRAINT "booking_records_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_bookings" ADD CONSTRAINT "travel_bookings_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_ledger" ADD CONSTRAINT "pay_ledger_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_mandates" ADD CONSTRAINT "pay_mandates_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_records" ADD CONSTRAINT "pay_records_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "booking_attempts_user_idx" ON "booking_attempts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "booking_records_user_idx" ON "booking_records" USING btree ("user_id","starts_local");--> statement-breakpoint
CREATE INDEX "travel_bookings_user_idx" ON "travel_bookings" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "travel_bookings_status_idx" ON "travel_bookings" USING btree ("status");--> statement-breakpoint
CREATE INDEX "travel_bookings_keys_idx" ON "travel_bookings" USING gin ("keys");--> statement-breakpoint
CREATE INDEX "pay_ledger_mandate_idx" ON "pay_ledger" USING btree ("mandate_id","created_at");--> statement-breakpoint
CREATE INDEX "pay_ledger_user_idx" ON "pay_ledger" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "pay_mandates_user_idx" ON "pay_mandates" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pay_records_user_seq_idx" ON "pay_records" USING btree ("user_id","seq");