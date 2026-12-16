CREATE TABLE "memory_health_marks" (
	"key" text PRIMARY KEY NOT NULL,
	"typed_from" integer NOT NULL,
	"shadow_read_to" integer,
	"marked_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ops_alert_events" ADD COLUMN "quoted" text;--> statement-breakpoint
ALTER TABLE "memory_health_marks" ADD CONSTRAINT "memory_health_marks_key_memory_documents_key_fk" FOREIGN KEY ("key") REFERENCES "public"."memory_documents"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_alert_events" ADD CONSTRAINT "ops_alert_events_quoted_check" CHECK ("ops_alert_events"."quoted" IS NULL OR "ops_alert_events"."quoted" IN ('p50', 'p95'));--> statement-breakpoint
INSERT INTO "memory_health_marks" ("key", "typed_from")
SELECT "d"."key", GREATEST(
  COALESCE((substring("d"."content" from 'lastAllocatedIndex=([0-9]+)'))::integer + 1, 0),
  COALESCE((SELECT max(("m")[1]::integer) + 1 FROM regexp_matches("d"."content", '(?:^|\n)([0-9]+): ', 'g') AS "m"), 0)
)
FROM "memory_documents" AS "d"
ON CONFLICT ("key") DO NOTHING;
