CREATE TABLE "audit_chain_heads" (
	"chain_id" text PRIMARY KEY NOT NULL,
	"tier" text NOT NULL,
	"head_seq" bigint DEFAULT 0 NOT NULL,
	"head_hash" text NOT NULL,
	"head_at" timestamp (3) with time zone,
	"floor_seq" bigint DEFAULT 0 NOT NULL,
	"floor_hash" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_checkpoint_anchors" (
	"checkpoint_seq" bigint PRIMARY KEY NOT NULL,
	"adapter" text NOT NULL,
	"key" text NOT NULL,
	"locked_until" timestamp (3) with time zone,
	"anchored_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_checkpoint_heads" (
	"checkpoint_seq" bigint NOT NULL,
	"chain_id" text NOT NULL,
	"tier" text NOT NULL,
	"head_seq" bigint NOT NULL,
	"head_hash" text NOT NULL,
	"head_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "audit_checkpoint_heads_checkpoint_seq_chain_id_pk" PRIMARY KEY("checkpoint_seq","chain_id")
);
--> statement-breakpoint
CREATE TABLE "audit_checkpoints" (
	"seq" bigint PRIMARY KEY NOT NULL,
	"at" timestamp (3) with time zone NOT NULL,
	"cell" text NOT NULL,
	"prev_hash" text NOT NULL,
	"merkle_root" text NOT NULL,
	"chains_changed" integer NOT NULL,
	"rows_total" bigint NOT NULL,
	"key_id" text NOT NULL,
	"signature" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_event_details" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"subject_ref" text,
	"salt" text NOT NULL,
	"ciphertext" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain_id" text NOT NULL,
	"seq" bigint NOT NULL,
	"prev_hash" text NOT NULL,
	"row_hash" text NOT NULL,
	"at" timestamp (3) with time zone NOT NULL,
	"type" text NOT NULL,
	"tier" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_ref" text,
	"subject_ref" text,
	"target_kind" text,
	"target_ref" text,
	"market" text,
	"subnational" text,
	"channel" text,
	"adapter" text,
	"rule" text,
	"decision" text,
	"effect_class" text,
	"approval_id" text,
	"trace_id" text,
	"policy_version" text,
	"reason_code" text,
	"item_count" integer,
	"detail_commit" text,
	"dedupe_key" text,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "audit_events_tier_check" CHECK ("audit_events"."tier" IN ('R13', 'R24', 'R60')),
	CONSTRAINT "audit_events_actor_check" CHECK ("audit_events"."actor_kind" IN ('user', 'agent', 'worker', 'operator', 'system')),
	CONSTRAINT "audit_events_seq_check" CHECK ("audit_events"."seq" >= 1),
	CONSTRAINT "audit_events_expiry_check" CHECK ("audit_events"."expires_at" >= "audit_events"."at" + interval '12 months'),
	CONSTRAINT "audit_events_type_code_check" CHECK (("audit_events"."type" IS NULL OR "audit_events"."type" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_chain_code_check" CHECK (("audit_events"."chain_id" IS NULL OR "audit_events"."chain_id" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_actor_ref_code_check" CHECK (("audit_events"."actor_ref" IS NULL OR "audit_events"."actor_ref" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_subject_ref_code_check" CHECK (("audit_events"."subject_ref" IS NULL OR "audit_events"."subject_ref" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_target_kind_code_check" CHECK (("audit_events"."target_kind" IS NULL OR "audit_events"."target_kind" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_target_ref_code_check" CHECK (("audit_events"."target_ref" IS NULL OR "audit_events"."target_ref" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_market_code_check" CHECK (("audit_events"."market" IS NULL OR "audit_events"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_subnational_code_check" CHECK (("audit_events"."subnational" IS NULL OR "audit_events"."subnational" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_channel_code_check" CHECK (("audit_events"."channel" IS NULL OR "audit_events"."channel" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_adapter_code_check" CHECK (("audit_events"."adapter" IS NULL OR "audit_events"."adapter" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_rule_code_check" CHECK (("audit_events"."rule" IS NULL OR "audit_events"."rule" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_decision_code_check" CHECK (("audit_events"."decision" IS NULL OR "audit_events"."decision" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_effect_code_check" CHECK (("audit_events"."effect_class" IS NULL OR "audit_events"."effect_class" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_approval_code_check" CHECK (("audit_events"."approval_id" IS NULL OR "audit_events"."approval_id" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_trace_code_check" CHECK (("audit_events"."trace_id" IS NULL OR "audit_events"."trace_id" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_policy_code_check" CHECK (("audit_events"."policy_version" IS NULL OR "audit_events"."policy_version" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_reason_code_check" CHECK (("audit_events"."reason_code" IS NULL OR "audit_events"."reason_code" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_commit_code_check" CHECK (("audit_events"."detail_commit" IS NULL OR "audit_events"."detail_commit" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "audit_events_dedupe_code_check" CHECK (("audit_events"."dedupe_key" IS NULL OR "audit_events"."dedupe_key" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "audit_legal_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_id" uuid,
	"reason_code" text NOT NULL,
	"set_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "audit_subject_keys" (
	"subject_id" uuid PRIMARY KEY NOT NULL,
	"wrapped_keys" text NOT NULL,
	"destroy_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_subjects" (
	"subject_hash" text PRIMARY KEY NOT NULL,
	"subject_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_subjects_subject_id_unique" UNIQUE("subject_id")
);
--> statement-breakpoint
CREATE TABLE "cost_ledger" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cost_ledger_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"at" timestamp (3) with time zone NOT NULL,
	"trace_id" text,
	"subject_ref" text,
	"market" text NOT NULL,
	"port" text NOT NULL,
	"adapter" text NOT NULL,
	"kind" text NOT NULL,
	"model" text,
	"route" text,
	"attempt" text,
	"input_tokens" integer,
	"cached_tokens" integer,
	"cache_write_tokens" integer,
	"output_tokens" integer,
	"reasoning_tokens" integer,
	"audio_seconds" double precision,
	"calls" integer,
	"cost_micros" bigint,
	"unknown_reason" text,
	"provider_response_id" text,
	CONSTRAINT "cost_ledger_cost_or_reason_check" CHECK (("cost_ledger"."cost_micros" IS NOT NULL) <> ("cost_ledger"."unknown_reason" IS NOT NULL)),
	CONSTRAINT "cost_ledger_reason_code_check" CHECK (("cost_ledger"."unknown_reason" IS NULL OR "cost_ledger"."unknown_reason" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "cost_ledger_model_code_check" CHECK (("cost_ledger"."model" IS NULL OR "cost_ledger"."model" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "cost_spend_windows" (
	"subject_ref" text NOT NULL,
	"market" text NOT NULL,
	"window_start" timestamp (3) with time zone NOT NULL,
	"known_micros" bigint DEFAULT 0 NOT NULL,
	"unknown_calls" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cost_spend_windows_subject_ref_market_window_start_pk" PRIMARY KEY("subject_ref","market","window_start")
);
--> statement-breakpoint
CREATE TABLE "crisis_referral_counts" (
	"day" text NOT NULL,
	"state" text NOT NULL,
	"market" text NOT NULL,
	"referrals" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "crisis_referral_counts_day_state_market_pk" PRIMARY KEY("day","state","market"),
	CONSTRAINT "crisis_referral_counts_state_code_check" CHECK (("crisis_referral_counts"."state" IS NULL OR "crisis_referral_counts"."state" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "delivered_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trace_id" text,
	"span_id" text,
	"turn_key" text,
	"market" text,
	"channel" text NOT NULL,
	"adapter" text,
	"provider_message_id" text,
	"outcome" text NOT NULL,
	"reason" text,
	"content_commit" text,
	"kind" text NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivered_messages_outcome_check" CHECK ("delivered_messages"."outcome" IN ('native', 'degraded', 'skipped', 'blocked')),
	CONSTRAINT "delivered_messages_reason_code_check" CHECK (("delivered_messages"."reason" IS NULL OR "delivered_messages"."reason" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "delivered_messages_commit_code_check" CHECK (("delivered_messages"."content_commit" IS NULL OR "delivered_messages"."content_commit" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "delivered_messages_kind_code_check" CHECK (("delivered_messages"."kind" IS NULL OR "delivered_messages"."kind" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "message_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trace_id" text NOT NULL,
	"tool_call_id" text,
	"source_kind" text NOT NULL,
	"source_ref" text NOT NULL,
	"tainted" integer DEFAULT 0 NOT NULL,
	"fetched_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_sources_ref_code_check" CHECK (("message_sources"."source_ref" IS NULL OR "message_sources"."source_ref" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "message_sources_call_code_check" CHECK (("message_sources"."tool_call_id" IS NULL OR "message_sources"."tool_call_id" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "telemetry_points" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "telemetry_points_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"value" double precision NOT NULL,
	"labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "telemetry_points_name_code_check" CHECK (("telemetry_points"."name" IS NULL OR "telemetry_points"."name" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "telemetry_rollups" (
	"hour" timestamp (3) with time zone NOT NULL,
	"name" text NOT NULL,
	"labels_key" text NOT NULL,
	"labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"count" bigint NOT NULL,
	"sum" double precision NOT NULL,
	"min" double precision NOT NULL,
	"max" double precision NOT NULL,
	"p50" double precision NOT NULL,
	"p95" double precision NOT NULL,
	CONSTRAINT "telemetry_rollups_hour_name_labels_key_pk" PRIMARY KEY("hour","name","labels_key")
);
--> statement-breakpoint
CREATE TABLE "telemetry_spans" (
	"trace_id" text NOT NULL,
	"span_id" text NOT NULL,
	"parent_span_id" text,
	"name" text NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"duration_ms" double precision NOT NULL,
	"outcome" text NOT NULL,
	"error_tag" text,
	"attributes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "telemetry_spans_trace_id_span_id_pk" PRIMARY KEY("trace_id","span_id"),
	CONSTRAINT "telemetry_spans_name_code_check" CHECK (("telemetry_spans"."name" IS NULL OR "telemetry_spans"."name" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "telemetry_spans_error_code_check" CHECK (("telemetry_spans"."error_tag" IS NULL OR "telemetry_spans"."error_tag" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
ALTER TABLE "control_plane_decisions" ADD COLUMN "trace_id" text;--> statement-breakpoint
ALTER TABLE "conversation_messages" ADD COLUMN "trace_id" text;--> statement-breakpoint
ALTER TABLE "audit_checkpoint_anchors" ADD CONSTRAINT "audit_checkpoint_anchors_checkpoint_seq_audit_checkpoints_seq_fk" FOREIGN KEY ("checkpoint_seq") REFERENCES "public"."audit_checkpoints"("seq") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_checkpoint_heads" ADD CONSTRAINT "audit_checkpoint_heads_checkpoint_seq_audit_checkpoints_seq_fk" FOREIGN KEY ("checkpoint_seq") REFERENCES "public"."audit_checkpoints"("seq") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_event_details" ADD CONSTRAINT "audit_event_details_event_id_audit_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."audit_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_chain_heads_head_at_idx" ON "audit_chain_heads" USING btree ("head_at");--> statement-breakpoint
CREATE INDEX "audit_checkpoint_heads_chain_idx" ON "audit_checkpoint_heads" USING btree ("chain_id","checkpoint_seq");--> statement-breakpoint
CREATE INDEX "audit_event_details_subject_idx" ON "audit_event_details" USING btree ("subject_ref");--> statement-breakpoint
CREATE INDEX "audit_event_details_expires_idx" ON "audit_event_details" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "audit_events_chain_seq_uidx" ON "audit_events" USING btree ("chain_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "audit_events_chain_dedupe_uidx" ON "audit_events" USING btree ("chain_id","dedupe_key") WHERE "audit_events"."dedupe_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "audit_events_trace_idx" ON "audit_events" USING btree ("trace_id");--> statement-breakpoint
CREATE INDEX "audit_events_type_at_idx" ON "audit_events" USING btree ("type","at");--> statement-breakpoint
CREATE INDEX "audit_events_expires_idx" ON "audit_events" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "audit_events_subject_idx" ON "audit_events" USING btree ("subject_ref","at");--> statement-breakpoint
CREATE INDEX "audit_subject_keys_destroy_idx" ON "audit_subject_keys" USING btree ("destroy_at");--> statement-breakpoint
CREATE INDEX "cost_ledger_at_idx" ON "cost_ledger" USING btree ("at");--> statement-breakpoint
CREATE INDEX "cost_ledger_subject_idx" ON "cost_ledger" USING btree ("subject_ref","at");--> statement-breakpoint
CREATE INDEX "cost_ledger_trace_idx" ON "cost_ledger" USING btree ("trace_id");--> statement-breakpoint
CREATE INDEX "cost_spend_windows_start_idx" ON "cost_spend_windows" USING btree ("window_start");--> statement-breakpoint
CREATE INDEX "delivered_messages_trace_idx" ON "delivered_messages" USING btree ("trace_id");--> statement-breakpoint
CREATE INDEX "delivered_messages_turn_idx" ON "delivered_messages" USING btree ("turn_key");--> statement-breakpoint
CREATE INDEX "delivered_messages_provider_idx" ON "delivered_messages" USING btree ("channel","provider_message_id");--> statement-breakpoint
CREATE INDEX "delivered_messages_at_idx" ON "delivered_messages" USING btree ("at");--> statement-breakpoint
CREATE INDEX "message_sources_trace_idx" ON "message_sources" USING btree ("trace_id");--> statement-breakpoint
CREATE INDEX "message_sources_fetched_idx" ON "message_sources" USING btree ("fetched_at");--> statement-breakpoint
CREATE INDEX "telemetry_points_name_at_idx" ON "telemetry_points" USING btree ("name","at");--> statement-breakpoint
CREATE INDEX "telemetry_points_at_idx" ON "telemetry_points" USING btree ("at");--> statement-breakpoint
CREATE INDEX "telemetry_rollups_name_hour_idx" ON "telemetry_rollups" USING btree ("name","hour");--> statement-breakpoint
CREATE INDEX "telemetry_spans_started_idx" ON "telemetry_spans" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "control_plane_decisions_trace_idx" ON "control_plane_decisions" USING btree ("trace_id");--> statement-breakpoint
-- Hand written, and the point of this migration. A row in the ledger cannot be changed by
-- anything, and cannot be removed until the end of its tier, unless a legal hold says it
-- stays. A role that owns the table can still turn these off: `pnpm ctl audit verify` says so
-- when the writer does, and the signed checkpoints are what catch it if someone does.
CREATE FUNCTION audit_events_refuse_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
    AND OLD.expires_at <= now()
    AND NOT EXISTS (
      SELECT 1 FROM audit_legal_holds
      WHERE released_at IS NULL
        AND (subject_id IS NULL OR subject_id::text = OLD.subject_ref)
    )
  THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_events is append-only: % refused on row %', TG_OP, OLD.id
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_refuse_change();
--> statement-breakpoint
CREATE FUNCTION audit_refuse_truncate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% cannot be truncated', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION audit_refuse_truncate();
--> statement-breakpoint
-- A head only ever moves forward, so taking rows off the end has to get past this as well.
CREATE FUNCTION audit_chain_heads_forward_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
    AND NEW.chain_id = OLD.chain_id
    AND NEW.head_seq >= OLD.head_seq
    AND NEW.floor_seq >= OLD.floor_seq
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_chain_heads only moves forward: % refused on %', TG_OP, OLD.chain_id
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_chain_heads_forward
  BEFORE UPDATE OR DELETE ON audit_chain_heads
  FOR EACH ROW EXECUTE FUNCTION audit_chain_heads_forward_only();
--> statement-breakpoint
CREATE TRIGGER audit_chain_heads_no_truncate
  BEFORE TRUNCATE ON audit_chain_heads
  FOR EACH STATEMENT EXECUTE FUNCTION audit_refuse_truncate();
--> statement-breakpoint
-- A checkpoint never changes, and its own period is longer than any row it pinned.
CREATE FUNCTION audit_checkpoints_refuse_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.at < now() - interval '84 months' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_checkpoints is append-only: % refused on %', TG_OP, OLD.seq
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_checkpoints_append_only
  BEFORE UPDATE OR DELETE ON audit_checkpoints
  FOR EACH ROW EXECUTE FUNCTION audit_checkpoints_refuse_change();
--> statement-breakpoint
CREATE TRIGGER audit_checkpoints_no_truncate
  BEFORE TRUNCATE ON audit_checkpoints
  FOR EACH STATEMENT EXECUTE FUNCTION audit_refuse_truncate();
--> statement-breakpoint
CREATE FUNCTION audit_checkpoint_heads_refuse_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.head_at < now() - interval '60 months' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_checkpoint_heads is append-only: % refused on %', TG_OP, OLD.chain_id
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_checkpoint_heads_append_only
  BEFORE UPDATE OR DELETE ON audit_checkpoint_heads
  FOR EACH ROW EXECUTE FUNCTION audit_checkpoint_heads_refuse_change();
--> statement-breakpoint
CREATE TRIGGER audit_checkpoint_heads_no_truncate
  BEFORE TRUNCATE ON audit_checkpoint_heads
  FOR EACH STATEMENT EXECUTE FUNCTION audit_refuse_truncate();
