-- A chain's words by their pieces (the cold check on batch 7b's fixes, its R2): their request, the
-- plan's name, and each step's name and what its leg is told or its reminder says, each as the
-- words came in (theirs, where their turn was read; the model's, where plan_errand's call was
-- read), so a leg is worded from these alone and never by framing the plan's text, which any file
-- could have written. A plan built in code keeps none, and no leg is worded for it. Every chain
-- kept before this holds its words as legacy pieces, one per field, and none where it had none (an
-- empty string is none, and a step row whose place no step of the plan stands at, below 1, has none,
-- since a negative index would read the plan from its end);
-- no leg is worded from a legacy piece, so such a chain's next leg starts nothing. No chain or step
-- written from here on can hold a legacy piece: the triggers refuse one that an insert carries or
-- an update adds, as 0102's do for a job's.
ALTER TABLE "chain_steps" ADD COLUMN "named" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "chain_steps" ADD COLUMN "assigned" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN "named" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN "asked" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "chains" SET
  "asked" = CASE WHEN "request" IS NULL OR "request" = '' THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('legacy', "request")) END,
  "named" = CASE WHEN jsonb_typeof("plan"->'label') = 'string' AND "plan"->>'label' <> '' THEN jsonb_build_array(jsonb_build_object('legacy', "plan"->>'label')) ELSE '[]'::jsonb END;--> statement-breakpoint
UPDATE "chain_steps" SET
  "named" = CASE
    WHEN "chain_steps"."place" >= 1
      AND jsonb_typeof("chains"."plan"->'steps'->("chain_steps"."place" - 1)->'label') = 'string'
      AND "chains"."plan"->'steps'->("chain_steps"."place" - 1)->>'label' <> ''
      THEN jsonb_build_array(jsonb_build_object('legacy', "chains"."plan"->'steps'->("chain_steps"."place" - 1)->>'label'))
    ELSE '[]'::jsonb
  END,
  "assigned" = CASE
    WHEN "chain_steps"."place" >= 1
      AND "chains"."plan"->'steps'->("chain_steps"."place" - 1)->>'kind' = 'job'
      AND jsonb_typeof("chains"."plan"->'steps'->("chain_steps"."place" - 1)->'assignment') = 'string'
      AND "chains"."plan"->'steps'->("chain_steps"."place" - 1)->>'assignment' <> ''
      THEN jsonb_build_array(jsonb_build_object('legacy', "chains"."plan"->'steps'->("chain_steps"."place" - 1)->>'assignment'))
    WHEN "chain_steps"."place" >= 1
      AND "chains"."plan"->'steps'->("chain_steps"."place" - 1)->>'kind' = 'act'
      AND jsonb_typeof("chains"."plan"->'steps'->("chain_steps"."place" - 1)->'text') = 'string'
      AND "chains"."plan"->'steps'->("chain_steps"."place" - 1)->>'text' <> ''
      THEN jsonb_build_array(jsonb_build_object('legacy', "chains"."plan"->'steps'->("chain_steps"."place" - 1)->>'text'))
    ELSE '[]'::jsonb
  END
FROM "chains"
WHERE "chains"."id" = "chain_steps"."chain_id";--> statement-breakpoint
CREATE FUNCTION chains_refuse_new_legacy() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF job_words_legacy_of(NEW.asked) <> '[]'::jsonb
        OR job_words_legacy_of(NEW.named) <> '[]'::jsonb THEN
        RAISE EXCEPTION 'A chain written after registry batch 7b holds no legacy words.';
      END IF;
    ELSIF NOT (
      job_words_legacy_of(NEW.asked) <@ job_words_legacy_of(OLD.asked)
      AND job_words_legacy_of(NEW.named) <@ job_words_legacy_of(OLD.named)
    ) THEN
      RAISE EXCEPTION 'A chain written after registry batch 7b holds no legacy words.';
    END IF;
    RETURN NEW;
  END;
  $$;--> statement-breakpoint
CREATE TRIGGER chains_no_new_legacy
  BEFORE INSERT OR UPDATE ON "chains"
  FOR EACH ROW EXECUTE FUNCTION chains_refuse_new_legacy();--> statement-breakpoint
CREATE FUNCTION chain_steps_refuse_new_legacy() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF job_words_legacy_of(NEW.named) <> '[]'::jsonb
        OR job_words_legacy_of(NEW.assigned) <> '[]'::jsonb THEN
        RAISE EXCEPTION 'A chain''s step written after registry batch 7b holds no legacy words.';
      END IF;
    ELSIF NOT (
      job_words_legacy_of(NEW.named) <@ job_words_legacy_of(OLD.named)
      AND job_words_legacy_of(NEW.assigned) <@ job_words_legacy_of(OLD.assigned)
    ) THEN
      RAISE EXCEPTION 'A chain''s step written after registry batch 7b holds no legacy words.';
    END IF;
    RETURN NEW;
  END;
  $$;--> statement-breakpoint
CREATE TRIGGER chain_steps_no_new_legacy
  BEFORE INSERT OR UPDATE ON "chain_steps"
  FOR EACH ROW EXECUTE FUNCTION chain_steps_refuse_new_legacy();
