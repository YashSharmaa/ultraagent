CREATE TABLE "turn_tool_counts" (
	"turn_key" text PRIMARY KEY NOT NULL,
	"path" text,
	"model_calls" integer DEFAULT 0 NOT NULL,
	"tool_calls" integer DEFAULT 0 NOT NULL,
	"families_offered" integer DEFAULT 0 NOT NULL,
	"families_called" integer DEFAULT 0 NOT NULL,
	"invalid_input" integer DEFAULT 0 NOT NULL,
	"unknown_name" integer DEFAULT 0 NOT NULL,
	"not_granted" integer DEFAULT 0 NOT NULL,
	"parked" integer DEFAULT 0 NOT NULL,
	"largest_result" text,
	"connections" text,
	"cap_hit" boolean DEFAULT false NOT NULL,
	"rerun_with_tools" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "turn_tool_counts_path_check" CHECK (("turn_tool_counts"."path" IS NULL OR "turn_tool_counts"."path" IN ('reply', 'coordinator', 'trap', 'degrade'))),
	CONSTRAINT "turn_tool_counts_largest_check" CHECK (("turn_tool_counts"."largest_result" IS NULL OR "turn_tool_counts"."largest_result" IN ('lt_8k', 'lt_32k', 'lt_64k', 'ge_64k'))),
	CONSTRAINT "turn_tool_counts_connections_check" CHECK (("turn_tool_counts"."connections" IS NULL OR "turn_tool_counts"."connections" IN ('none', 'google', 'microsoft', 'both', 'other'))),
	CONSTRAINT "turn_tool_counts_counts_check" CHECK ("turn_tool_counts"."model_calls" >= 0 AND "turn_tool_counts"."tool_calls" >= 0 AND "turn_tool_counts"."families_offered" >= 0 AND "turn_tool_counts"."families_called" >= 0 AND "turn_tool_counts"."invalid_input" >= 0 AND "turn_tool_counts"."unknown_name" >= 0 AND "turn_tool_counts"."not_granted" >= 0 AND "turn_tool_counts"."parked" >= 0)
);
--> statement-breakpoint
ALTER TABLE "turn_tool_counts" ADD CONSTRAINT "turn_tool_counts_turn_key_conversation_turns_turn_key_fk" FOREIGN KEY ("turn_key") REFERENCES "public"."conversation_turns"("turn_key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_points" ADD CONSTRAINT "telemetry_points_labels_code_check" CHECK (NOT jsonb_path_exists("telemetry_points"."labels", '$.* ? (@.type() != "string" || !(@ like_regex "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"))'));--> statement-breakpoint
ALTER TABLE "telemetry_spans" ADD CONSTRAINT "telemetry_spans_attributes_code_check" CHECK (NOT jsonb_path_exists("telemetry_spans"."attributes", '$.* ? (@.type() == "string" && !(@ like_regex "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"))'));