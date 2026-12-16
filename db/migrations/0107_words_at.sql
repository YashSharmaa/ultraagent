-- When a row's words were last written (the convergence cold check on registry 7b, items 4 and 6),
-- and, for a job and a chain, when words last went out of it (its own cold check, PRG293): a chain's
-- plan, their request and its pieces; a step's pieces, what it found and what a leg carries; a job's
-- label, request, assignment, pieces and changes; an errand's label, plan, loose end and closing
-- line. A stretch's forget ("since", "this conversation", "forget everything") and incognito's end
-- reach the words written in their time, into rows made before it too, by `words_at`; the nightly
-- retention run reaches what an older image's forget took out of a job's or a chain's text and left
-- in its pieces, by `words_cut_at`.
-- Each table's own trigger stamps them from the row's own times, whoever writes it (an older image
-- running on this schema during a deploy or a rollback included): made, at its `created_at` (a
-- step's `updated_at`); a word written that the field did not hold, at the `updated_at` that write
-- set, or now. A write that only takes words out (a job's end, delivery or cancel, an errand's end, a
-- forget, the nightly's own clear) or writes none (a press's flag on a plan) never moves `words_at`:
-- it moves `words_cut_at` where words went, on the two tables that keep one. A word is a run of
-- characters between spaces and punctuation in a field's strings and numbers, a JSON key and a
-- shape's `kind` (a string) being code's names for its form, and what a forget leaves is none: its mark
-- ("[forgotten]"), and a field it set to "that" or "…". Rows kept before this take their
-- `updated_at`, the latest their words could have been written, and no time words went.
ALTER TABLE "background_tasks" ADD COLUMN "words_at" timestamp (3) with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "background_tasks" ADD COLUMN "words_cut_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "chain_steps" ADD COLUMN "words_at" timestamp (3) with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN "words_at" timestamp (3) with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN "words_cut_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "errands" ADD COLUMN "words_at" timestamp (3) with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
UPDATE "chains" SET "words_at" = greatest("created_at", "updated_at");--> statement-breakpoint
UPDATE "chain_steps" SET "words_at" = "updated_at";--> statement-breakpoint
UPDATE "background_tasks" SET "words_at" = greatest("created_at", "updated_at");--> statement-breakpoint
UPDATE "errands" SET "words_at" = greatest("created_at", "updated_at");--> statement-breakpoint
CREATE FUNCTION words_held(value jsonb) RETURNS text[]
  LANGUAGE plpgsql
  IMMUTABLE
  AS $$
  DECLARE
    held text[] := '{}';
    member record;
    said text;
  BEGIN
    CASE jsonb_typeof(value)
      WHEN 'object' THEN
        FOR member IN SELECT pair.key, pair.item FROM jsonb_each(value) AS pair(key, item) LOOP
          -- A shape's `kind` names its form; a slot of that name that keeps words is read.
          IF member.key <> 'kind' OR jsonb_typeof(member.item) <> 'string' THEN
            held := held || words_held(member.item);
          END IF;
        END LOOP;
      WHEN 'array' THEN
        FOR member IN SELECT element.item FROM jsonb_array_elements(value) AS element(item) LOOP
          held := held || words_held(member.item);
        END LOOP;
      WHEN 'string', 'number' THEN
        said := value #>> '{}';
        IF btrim(said) NOT IN ('that', '…') THEN
          held := ARRAY(
            SELECT word
            FROM regexp_split_to_table(
              replace(said, '[forgotten]', ' '),
              '[[:space:][:punct:]…–—‘’“”«»•·¡¿。、，！？：；（）「」『』《》]+'
            ) AS word
            WHERE word <> ''
          );
        END IF;
      ELSE
        NULL;
    END CASE;
    RETURN held;
  END;
  $$;--> statement-breakpoint
CREATE FUNCTION words_written_at() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    fresh jsonb := to_jsonb(NEW);
    stale jsonb;
    name text;
    written boolean := false;
    cut boolean := false;
    stamp timestamptz;
  BEGIN
    IF TG_OP = 'INSERT' THEN
      NEW.words_at := coalesce(
        (fresh->>'created_at')::timestamptz,
        (fresh->>'updated_at')::timestamptz,
        now()
      );
      RETURN NEW;
    END IF;
    stale := to_jsonb(OLD);
    IF NEW.words_at IS DISTINCT FROM OLD.words_at THEN
      RETURN NEW;
    END IF;
    FOREACH name IN ARRAY TG_ARGV LOOP
      IF fresh->name IS DISTINCT FROM stale->name THEN
        written := written OR EXISTS (
          SELECT unnest(words_held(fresh->name))
          EXCEPT
          SELECT unnest(words_held(stale->name))
        );
        cut := cut OR EXISTS (
          SELECT unnest(words_held(stale->name))
          EXCEPT
          SELECT unnest(words_held(fresh->name))
        );
      END IF;
    END LOOP;
    stamp := CASE
      WHEN fresh->'updated_at' IS DISTINCT FROM stale->'updated_at'
        THEN (fresh->>'updated_at')::timestamptz
      ELSE now()
    END;
    IF cut AND fresh ? 'words_cut_at'
      AND fresh->'words_cut_at' IS NOT DISTINCT FROM stale->'words_cut_at' THEN
      NEW := jsonb_populate_record(NEW, jsonb_build_object('words_cut_at', stamp));
    END IF;
    IF written THEN
      NEW.words_at := stamp;
      RETURN NEW;
    END IF;
    -- Made at another time with no words written since: they were written when it was made.
    IF fresh ? 'created_at'
      AND fresh->'created_at' IS DISTINCT FROM stale->'created_at'
      AND stale->'words_at' = stale->'created_at' THEN
      NEW.words_at := (fresh->>'created_at')::timestamptz;
    END IF;
    RETURN NEW;
  END;
  $$;--> statement-breakpoint
CREATE TRIGGER chains_words_at
  BEFORE INSERT OR UPDATE OF "plan", "request", "named", "asked", "created_at" ON "chains"
  FOR EACH ROW EXECUTE FUNCTION words_written_at('plan', 'request', 'named', 'asked');--> statement-breakpoint
CREATE TRIGGER chain_steps_words_at
  BEFORE INSERT OR UPDATE OF "named", "assigned", "address", "site", "findings", "carry" ON "chain_steps"
  FOR EACH ROW EXECUTE FUNCTION words_written_at('named', 'assigned', 'address', 'site', 'findings', 'carry');--> statement-breakpoint
CREATE TRIGGER background_tasks_words_at
  BEFORE INSERT OR UPDATE OF "label", "request", "assignment", "asked", "told", "changes", "created_at" ON "background_tasks"
  FOR EACH ROW EXECUTE FUNCTION words_written_at('label', 'request', 'assignment', 'asked', 'told', 'changes');--> statement-breakpoint
CREATE TRIGGER errands_words_at
  BEFORE INSERT OR UPDATE OF "label", "plan", "owed_to", "due_said", "resolution", "created_at" ON "errands"
  FOR EACH ROW EXECUTE FUNCTION words_written_at('label', 'plan', 'owed_to', 'due_said', 'resolution');
