CREATE TABLE "beta_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market" text NOT NULL,
	"code_hash" text NOT NULL,
	"issued_by" text NOT NULL,
	"issued_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"held_by" text,
	"held_at" timestamp (3) with time zone,
	"accepted_by" text,
	"accepted_at" timestamp (3) with time zone,
	"revoked_at" timestamp (3) with time zone,
	"revoked_by" text,
	CONSTRAINT "beta_invites_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "beta_invites_code_hash_check" CHECK ("beta_invites"."code_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "beta_invites_subject_check" CHECK (("beta_invites"."held_by" is null or "beta_invites"."held_by" ~ '^[a-f0-9]{16,64}$') and ("beta_invites"."accepted_by" is null or "beta_invites"."accepted_by" ~ '^[a-f0-9]{16,64}$')),
	CONSTRAINT "beta_invites_expiry_check" CHECK ("beta_invites"."expires_at" > "beta_invites"."issued_at")
);
--> statement-breakpoint
CREATE INDEX "beta_invites_market_idx" ON "beta_invites" USING btree ("market");--> statement-breakpoint
CREATE INDEX "beta_invites_held_idx" ON "beta_invites" USING btree ("held_by");