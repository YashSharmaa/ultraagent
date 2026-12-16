-- What the framework filed a person's memory under was a digest that included the folder this code
-- ran from, so moving the deployment, or building it into a container, would leave everyone's memory
-- behind with nothing said. `agent/memory/profile.ts` now names a namespace, and each document moves
-- to the key that namespace gives it. The formula is `createMemoryScope` in Eve 1.0.0-rc.1, and
-- `tests/stable-stored-keys.test.ts` holds the two together. A workspace that somehow has more
-- than one document keeps its newest here, and the retention job takes the others once idle. One with
-- no workspace on it cannot be placed, so it stays where it is and goes the same way.
WITH digests AS (
  SELECT DISTINCT ON (workspace_id)
    key AS old_key,
    'memns1_' || rtrim(translate(encode(sha256(
      convert_to('namespace-v1', 'UTF8') || '\x00'::bytea
      || int4send(octet_length(convert_to('profile-memory-v1', 'UTF8')))
      || convert_to('profile-memory-v1', 'UTF8')
    ), 'base64'), '+/', '-_'), '=') AS namespace_digest,
    'memscope1_' || rtrim(translate(encode(sha256(
      convert_to('scope-scalar-v1', 'UTF8') || '\x00'::bytea
      || int4send(octet_length(convert_to(workspace_id, 'UTF8')))
      || convert_to(workspace_id, 'UTF8')
    ), 'base64'), '+/', '-_'), '=') AS scope_digest
  FROM memory_documents
  WHERE workspace_id IS NOT NULL
  ORDER BY workspace_id, updated_at DESC
)
UPDATE memory_documents AS document
SET key = 'memscope1_' || rtrim(translate(encode(sha256(
  convert_to('eve-memory-composite-v1', 'UTF8') || '\x00'::bytea
  || int4send(octet_length(convert_to(digests.namespace_digest, 'UTF8')))
  || convert_to(digests.namespace_digest, 'UTF8')
  || int4send(octet_length(convert_to(digests.scope_digest, 'UTF8')))
  || convert_to(digests.scope_digest, 'UTF8')
), 'base64'), '+/', '-_'), '=')
FROM digests
WHERE document.key = digests.old_key;
--> statement-breakpoint
-- Web sign-in by a texted code is gone. What it left: a phone number and its code in plain text in
-- `verification`, and sessions up to a week long that nothing could open any more.
DELETE FROM "verification" WHERE identifier ~ '^\+[0-9]+$';
--> statement-breakpoint
DELETE FROM "session";
