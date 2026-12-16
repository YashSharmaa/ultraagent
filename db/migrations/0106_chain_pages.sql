-- The page a chain's checkout opens where what it reads found none of its own (the cold check on
-- batch 7b's fixes): its address and its site by their pieces, as the model wrote them in the plan
-- plan_errand's call sent, so the card it starts from is made of the model's words as the model's
-- (with the step's own name, kept since 0104), never of the plan's text framed as our record's. A
-- step kept before this holds none, so a checkout of a chain kept before finds no page of the
-- plan's, as a chain kept before 0104 starts no leg. No step written from here on can hold a
-- legacy piece in them: the step's trigger now reads all four of its word columns.
ALTER TABLE "chain_steps" ADD COLUMN "address" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "chain_steps" ADD COLUMN "site" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE OR REPLACE FUNCTION chain_steps_refuse_new_legacy() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF job_words_legacy_of(NEW.named) <> '[]'::jsonb
        OR job_words_legacy_of(NEW.assigned) <> '[]'::jsonb
        OR job_words_legacy_of(NEW.address) <> '[]'::jsonb
        OR job_words_legacy_of(NEW.site) <> '[]'::jsonb THEN
        RAISE EXCEPTION 'A chain''s step written after registry batch 7b holds no legacy words.';
      END IF;
    ELSIF NOT (
      job_words_legacy_of(NEW.named) <@ job_words_legacy_of(OLD.named)
      AND job_words_legacy_of(NEW.assigned) <@ job_words_legacy_of(OLD.assigned)
      AND job_words_legacy_of(NEW.address) <@ job_words_legacy_of(OLD.address)
      AND job_words_legacy_of(NEW.site) <@ job_words_legacy_of(OLD.site)
    ) THEN
      RAISE EXCEPTION 'A chain''s step written after registry batch 7b holds no legacy words.';
    END IF;
    RETURN NEW;
  END;
  $$;
