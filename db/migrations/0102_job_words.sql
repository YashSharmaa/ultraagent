-- What a job is asked and told, each change it was given, an errand's plan and a routine's task, by
-- their pieces (registry batch 7b, decisions PRG238 and PRG242): a person's or a model's words with
-- their kind, or a seed's id with its values, so the words a worker reads are each a seed's or
-- framed words of their kind. Every row kept before this holds its words as legacy pieces, one per
-- field (and one per change, and per part of a plan), placed byte for byte through the `*.legacy`
-- seeds; a field a job's end had cleared stays empty. A job still open, or a routine still running,
-- keeps even empty words as a legacy piece of none (a job started on a forwarded message or a photo
-- with no caption, whose request was always empty): its end never cleared them, and its worker
-- starts on what it always would have (the cold check on batch 7b, decision PRG263). No row written
-- from here on can hold a legacy piece: the triggers refuse one that an insert carries or an update
-- adds.
ALTER TABLE "background_tasks" ADD COLUMN "asked" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "background_tasks" ADD COLUMN "told" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "task" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "background_tasks" SET
  "asked" = CASE WHEN "request" = '' AND "status" NOT IN ('queued', 'running', 'waiting_approval', 'judging') THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('legacy', "request")) END,
  "told" = CASE WHEN "assignment" = '' AND "status" NOT IN ('queued', 'running', 'waiting_approval', 'judging') THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('legacy', "assignment")) END,
  "changes" = COALESCE(
    (
      SELECT jsonb_agg(jsonb_build_object('legacy', kept.change) ORDER BY kept.place)
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof("changes") = 'array' THEN "changes" ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS kept(change, place)
    ),
    '[]'::jsonb
  );--> statement-breakpoint
UPDATE "scheduled_agent_jobs" SET "task" = CASE WHEN "prompt" = '' AND "status" IN ('completed', 'deleted') THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('legacy', "prompt")) END;--> statement-breakpoint
UPDATE "errands" SET "plan" = "plan"
  || jsonb_build_object(
    'asked', jsonb_build_array(jsonb_build_object('legacy', COALESCE("plan"->>'request', ''))),
    'told', jsonb_build_array(jsonb_build_object('legacy', COALESCE("plan"->>'assignment', '')))
  )
  || CASE
    WHEN jsonb_typeof("plan"->'parts') = 'array' THEN jsonb_build_object(
      'partsTold',
      COALESCE(
        (
          SELECT jsonb_agg(jsonb_build_array(jsonb_build_object('legacy', kept.part)) ORDER BY kept.place)
          FROM jsonb_array_elements_text("plan"->'parts') WITH ORDINALITY AS kept(part, place)
        ),
        '[]'::jsonb
      )
    )
    ELSE '{}'::jsonb
  END
WHERE jsonb_typeof("plan") = 'object' AND NOT ("plan" ? 'asked');--> statement-breakpoint
CREATE FUNCTION job_words_legacy_of(words jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT COALESCE(jsonb_agg(piece), '[]'::jsonb)
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(words) = 'array' THEN words ELSE '[]'::jsonb END) AS piece
    WHERE jsonb_typeof(piece) = 'object' AND piece ? 'legacy'
  $$;--> statement-breakpoint
CREATE FUNCTION job_words_plan_legacy_of(plan jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT job_words_legacy_of(plan->'asked')
      || job_words_legacy_of(plan->'told')
      || COALESCE(
        (
          SELECT jsonb_agg(piece)
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(plan->'partsTold') = 'array' THEN plan->'partsTold' ELSE '[]'::jsonb END
          ) AS part,
          jsonb_array_elements(CASE WHEN jsonb_typeof(part) = 'array' THEN part ELSE '[]'::jsonb END) AS piece
          WHERE jsonb_typeof(piece) = 'object' AND piece ? 'legacy'
        ),
        '[]'::jsonb
      )
  $$;--> statement-breakpoint
CREATE FUNCTION background_tasks_refuse_new_legacy() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF job_words_legacy_of(NEW.asked) <> '[]'::jsonb
        OR job_words_legacy_of(NEW.told) <> '[]'::jsonb
        OR job_words_legacy_of(NEW.changes) <> '[]'::jsonb THEN
        RAISE EXCEPTION 'A job written after registry batch 7b holds no legacy words.';
      END IF;
    ELSIF NOT (
      job_words_legacy_of(NEW.asked) <@ job_words_legacy_of(OLD.asked)
      AND job_words_legacy_of(NEW.told) <@ job_words_legacy_of(OLD.told)
      AND job_words_legacy_of(NEW.changes) <@ job_words_legacy_of(OLD.changes)
    ) THEN
      RAISE EXCEPTION 'A job written after registry batch 7b holds no legacy words.';
    END IF;
    RETURN NEW;
  END;
  $$;--> statement-breakpoint
CREATE TRIGGER background_tasks_no_new_legacy
  BEFORE INSERT OR UPDATE ON "background_tasks"
  FOR EACH ROW EXECUTE FUNCTION background_tasks_refuse_new_legacy();--> statement-breakpoint
CREATE FUNCTION scheduled_agent_jobs_refuse_new_legacy() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF job_words_legacy_of(NEW.task) <> '[]'::jsonb THEN
        RAISE EXCEPTION 'A routine written after registry batch 7b holds no legacy words.';
      END IF;
    ELSIF NOT (job_words_legacy_of(NEW.task) <@ job_words_legacy_of(OLD.task)) THEN
      RAISE EXCEPTION 'A routine written after registry batch 7b holds no legacy words.';
    END IF;
    RETURN NEW;
  END;
  $$;--> statement-breakpoint
CREATE TRIGGER scheduled_agent_jobs_no_new_legacy
  BEFORE INSERT OR UPDATE ON "scheduled_agent_jobs"
  FOR EACH ROW EXECUTE FUNCTION scheduled_agent_jobs_refuse_new_legacy();--> statement-breakpoint
CREATE FUNCTION errands_refuse_new_legacy() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF job_words_plan_legacy_of(NEW.plan) <> '[]'::jsonb THEN
        RAISE EXCEPTION 'An errand written after registry batch 7b holds no legacy words.';
      END IF;
    ELSIF NOT (job_words_plan_legacy_of(NEW.plan) <@ job_words_plan_legacy_of(OLD.plan)) THEN
      RAISE EXCEPTION 'An errand written after registry batch 7b holds no legacy words.';
    END IF;
    RETURN NEW;
  END;
  $$;--> statement-breakpoint
CREATE TRIGGER errands_no_new_legacy
  BEFORE INSERT OR UPDATE ON "errands"
  FOR EACH ROW EXECUTE FUNCTION errands_refuse_new_legacy();
