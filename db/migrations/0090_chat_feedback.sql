-- Feedback from the chat (FBK1 to FBK18): the words a person approved for our team, with what it is
-- about and where it came from as codes, tied to no account, subject, chat or trace, with the UTC
-- day it came in and never the time (FBK18), deleted after its kept days; the marks the limits
-- count, keyed hashes and numbers, a person's day count with its day and no instant, gone within
-- two days; and the day counts' names opened to `feedback.*` (FBK13), codes and numbers as before.
CREATE TABLE "chat_feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"words" text NOT NULL,
	"area" text NOT NULL,
	"release" text NOT NULL,
	"market" text NOT NULL,
	"channel" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "chat_feedback_area_code" CHECK ("chat_feedback"."area" IN ('calendar', 'email', 'browsing', 'bookings', 'memory', 'other')),
	CONSTRAINT "chat_feedback_codes" CHECK ("chat_feedback"."release" ~ '^v[0-9]+(\.[0-9]+){2}$' AND "chat_feedback"."market" ~ '^[a-z][a-z0-9-]{1,30}$' AND "chat_feedback"."channel" ~ '^[a-z][a-z0-9_]{1,30}$'),
	CONSTRAINT "chat_feedback_words_size" CHECK (char_length("chat_feedback"."words") BETWEEN 12 AND 480),
	CONSTRAINT "chat_feedback_whole_days" CHECK ("chat_feedback"."created_at" = date_trunc('day', "chat_feedback"."created_at", 'UTC') AND "chat_feedback"."expires_at" = date_trunc('day', "chat_feedback"."expires_at", 'UTC'))
);
--> statement-breakpoint
CREATE TABLE "feedback_marks" (
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"day" date NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"last_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "feedback_marks_kind_key_pk" PRIMARY KEY("kind","key"),
	CONSTRAINT "feedback_marks_kind" CHECK ("feedback_marks"."kind" IN ('offered', 'stored')),
	CONSTRAINT "feedback_marks_key_hash" CHECK ("feedback_marks"."key" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "feedback_marks_stored_day" CHECK ("feedback_marks"."kind" <> 'stored' OR "feedback_marks"."last_at" = date_trunc('day', "feedback_marks"."last_at", 'UTC'))
);
--> statement-breakpoint
ALTER TABLE "eq_day_counts" DROP CONSTRAINT "eq_day_counts_name_check";--> statement-breakpoint
CREATE INDEX "chat_feedback_created_idx" ON "chat_feedback" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "chat_feedback_expires_idx" ON "chat_feedback" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "feedback_marks_day_idx" ON "feedback_marks" USING btree ("day");--> statement-breakpoint
ALTER TABLE "eq_day_counts" ADD CONSTRAINT "eq_day_counts_name_check" CHECK ("eq_day_counts"."name" ~ '^(eq|memory|feedback)\.[a-z_]+$');