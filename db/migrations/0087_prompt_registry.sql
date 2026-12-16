-- The prompt and tool registry, batch 0 (design 4): versions, approvals, what serves where, their
-- audit, and the version sets a call's `artifact_set` stands for, on the cost ledger too (design 7).
CREATE TABLE "prompt_active" (
	"artifact_id" text NOT NULL,
	"scope" text NOT NULL,
	"mode" text NOT NULL,
	"version" integer,
	"killed" boolean DEFAULT false NOT NULL,
	"updated_by" text NOT NULL,
	"reason" text NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompt_active_artifact_id_scope_pk" PRIMARY KEY("artifact_id","scope"),
	CONSTRAINT "prompt_active_id_check" CHECK ("prompt_active"."artifact_id" ~ '^[a-z-]+/[a-z0-9]([a-z0-9.-]{0,78}[a-z0-9])?$'),
	CONSTRAINT "prompt_active_scope_check" CHECK ("prompt_active"."scope" ~ '^(all|population:(founder|tester|public|synthetic)|market:[a-z][a-z0-9-]{1,30})$'),
	CONSTRAINT "prompt_active_mode_check" CHECK (("prompt_active"."mode" = 'version' AND "prompt_active"."version" IS NOT NULL AND NOT "prompt_active"."killed") OR ("prompt_active"."mode" = 'seed' AND "prompt_active"."version" IS NULL)),
	CONSTRAINT "prompt_active_reason_check" CHECK ("prompt_active"."reason" <> '')
);
--> statement-breakpoint
CREATE TABLE "prompt_approvals" (
	"artifact_id" text NOT NULL,
	"version" integer NOT NULL,
	"approved_by" text NOT NULL,
	"solo" boolean DEFAULT false NOT NULL,
	"reason" text NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompt_approvals_artifact_id_version_approved_by_pk" PRIMARY KEY("artifact_id","version","approved_by"),
	CONSTRAINT "prompt_approvals_reason_check" CHECK ("prompt_approvals"."reason" <> '')
);
--> statement-breakpoint
CREATE TABLE "prompt_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"artifact_id" text NOT NULL,
	"version" integer,
	"scope" text,
	"reason" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompt_audit_action_check" CHECK ("prompt_audit"."action" IN ('proposed', 'approved', 'activated', 'rolled_back', 'killed')),
	CONSTRAINT "prompt_audit_reason_check" CHECK ("prompt_audit"."reason" <> '')
);
--> statement-breakpoint
CREATE TABLE "prompt_sets" (
	"set" text PRIMARY KEY NOT NULL,
	"members" jsonb NOT NULL,
	"first_seen_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompt_sets_set_check" CHECK ("prompt_sets"."set" ~ '^ps-[0-9a-f]{16}$')
);
--> statement-breakpoint
CREATE TABLE "prompt_versions" (
	"artifact_id" text NOT NULL,
	"version" integer NOT NULL,
	"body" text NOT NULL,
	"slots" jsonb NOT NULL,
	"question" jsonb,
	"tool" jsonb,
	"promise" jsonb NOT NULL,
	"class" text NOT NULL,
	"digest" text NOT NULL,
	"seed_version" integer NOT NULL,
	"seed_digest" text NOT NULL,
	"proposed_by" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompt_versions_artifact_id_version_pk" PRIMARY KEY("artifact_id","version"),
	CONSTRAINT "prompt_versions_id_check" CHECK ("prompt_versions"."artifact_id" ~ '^[a-z-]+/[a-z0-9]([a-z0-9.-]{0,78}[a-z0-9])?$'),
	CONSTRAINT "prompt_versions_version_check" CHECK ("prompt_versions"."version" > 0),
	CONSTRAINT "prompt_versions_seed_version_check" CHECK ("prompt_versions"."seed_version" > 0 AND "prompt_versions"."seed_version" < "prompt_versions"."version"),
	CONSTRAINT "prompt_versions_seed_digest_check" CHECK ("prompt_versions"."seed_digest" ~ '^pa-[0-9a-f]{16}$'),
	CONSTRAINT "prompt_versions_class_check" CHECK ("prompt_versions"."class" IN ('tunable', 'behaviour', 'safety')),
	CONSTRAINT "prompt_versions_digest_check" CHECK ("prompt_versions"."digest" ~ '^pa-[0-9a-f]{16}$'),
	CONSTRAINT "prompt_versions_reason_check" CHECK ("prompt_versions"."reason" <> '')
);
--> statement-breakpoint
ALTER TABLE "cost_ledger" ADD COLUMN "artifact_set" text;--> statement-breakpoint
CREATE INDEX "prompt_audit_artifact_idx" ON "prompt_audit" USING btree ("artifact_id","created_at");--> statement-breakpoint
CREATE INDEX "cost_ledger_artifact_set_idx" ON "cost_ledger" USING btree ("artifact_set","at");--> statement-breakpoint
ALTER TABLE "cost_ledger" ADD CONSTRAINT "cost_ledger_artifact_set_check" CHECK (("cost_ledger"."artifact_set" IS NULL OR "cost_ledger"."artifact_set" ~ '^ps-[0-9a-f]{16}$'));