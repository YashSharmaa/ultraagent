-- Three times a sweep reads to choose what to look at next, each NULL on a row kept before this
-- migration, meaning "not looked at since": such a row sorts first, and the time only ORDERS the
-- sweep, never decides whether anything goes or is sent. `held_read_at`: a held deletion (and a
-- held incognito window) the release sweep read and found still held, so one released later is
-- never stuck behind ten still held (S2). `help_looked_at`: an account the help sweep looked at,
-- so every connected account is reached in turn (cold audit 136).
ALTER TABLE "app_deletions" ADD COLUMN "held_read_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "connector_accounts" ADD COLUMN "help_looked_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "incognito_holds" ADD COLUMN "held_read_at" timestamp (3) with time zone;--> statement-breakpoint
-- Saved work (cold audit 71) was filed, as a person's memory was before 0032, under a digest of
-- the folder the agent ran from, so a move from a checkout to the image, or a second worktree on
-- one database, left every workstream out of recall and the find, read and forget tools.
-- `agent/memory/workstreams.ts` now names the namespace `workstreams-v1`, and each row moves to the
-- key that namespace gives its workspace: `createMemoryScope` in Eve 1.0.0-rc.8, the formula 0032
-- uses, held together by `tests/stable-stored-keys.test.ts`. One workstream kept under two
-- folders' keys moves its newest and leaves the other where it was, unread by chat and still
-- reached by export, erasure and idle retention, which go by workspace, and by a forget of that
-- workstream, which clears its copies under every key (B2V9). Nothing is deleted here.
WITH keyed AS (
  SELECT
    workspace_id,
    scope_key,
    id,
    'memscope1_' || rtrim(translate(encode(sha256(
      convert_to('eve-memory-composite-v1', 'UTF8') || '\x00'::bytea
      || int4send(octet_length(convert_to('memns1_' || rtrim(translate(encode(sha256(
        convert_to('namespace-v1', 'UTF8') || '\x00'::bytea
        || int4send(octet_length(convert_to('workstreams-v1', 'UTF8')))
        || convert_to('workstreams-v1', 'UTF8')
      ), 'base64'), '+/', '-_'), '='), 'UTF8')))
      || convert_to('memns1_' || rtrim(translate(encode(sha256(
        convert_to('namespace-v1', 'UTF8') || '\x00'::bytea
        || int4send(octet_length(convert_to('workstreams-v1', 'UTF8')))
        || convert_to('workstreams-v1', 'UTF8')
      ), 'base64'), '+/', '-_'), '='), 'UTF8')
      || int4send(octet_length(convert_to('memscope1_' || rtrim(translate(encode(sha256(
        convert_to('scope-scalar-v1', 'UTF8') || '\x00'::bytea
        || int4send(octet_length(convert_to(workspace_id, 'UTF8')))
        || convert_to(workspace_id, 'UTF8')
      ), 'base64'), '+/', '-_'), '='), 'UTF8')))
      || convert_to('memscope1_' || rtrim(translate(encode(sha256(
        convert_to('scope-scalar-v1', 'UTF8') || '\x00'::bytea
        || int4send(octet_length(convert_to(workspace_id, 'UTF8')))
        || convert_to(workspace_id, 'UTF8')
      ), 'base64'), '+/', '-_'), '='), 'UTF8')
    ), 'base64'), '+/', '-_'), '=') AS new_key,
    updated_at
  FROM workstreams
),
chosen AS (
  -- Per workstream, the row already at the new key if one is, else the newest.
  SELECT DISTINCT ON (workspace_id, id) workspace_id, scope_key, id, new_key
  FROM keyed
  ORDER BY workspace_id, id, (scope_key = new_key) DESC, updated_at DESC, scope_key
)
UPDATE workstreams AS saved
SET scope_key = chosen.new_key
FROM chosen
WHERE saved.workspace_id = chosen.workspace_id
  AND saved.scope_key = chosen.scope_key
  AND saved.id = chosen.id
  AND chosen.scope_key <> chosen.new_key;
