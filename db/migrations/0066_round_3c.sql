CREATE TABLE "span_split_accounts_hour" (
	"bucket" timestamp (3) with time zone NOT NULL,
	"name" text NOT NULL,
	"split" text NOT NULL,
	"key" text NOT NULL,
	"market" text NOT NULL,
	"accounts" integer NOT NULL,
	CONSTRAINT "span_split_accounts_hour_bucket_name_split_key_market_pk" PRIMARY KEY("bucket","name","split","key","market"),
	CONSTRAINT "span_split_accounts_hour_codes_check" CHECK ("span_split_accounts_hour"."name" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' AND "span_split_accounts_hour"."split" ~ '^[a-z_,]{1,120}$' AND "span_split_accounts_hour"."market" ~ '^[A-Za-z0-9_-]{1,40}$' AND "span_split_accounts_hour"."key" ~ '^[A-Za-z0-9_.:|/-]*$' AND char_length("span_split_accounts_hour"."key") <= 400),
	CONSTRAINT "span_split_accounts_hour_accounts_check" CHECK ("span_split_accounts_hour"."accounts" > 0)
);
--> statement-breakpoint
CREATE INDEX "span_split_accounts_hour_name_idx" ON "span_split_accounts_hour" USING btree ("name","bucket");