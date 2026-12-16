/**
 * A person with something in every place a person's words can be, on a real SQL engine, so a
 * test can look for them again afterwards. Each row carries the word it was given.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { z } from "zod";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  deploymentFieldKeys,
  openFieldWith,
  sealedFields,
} from "@db/sealing/cipher";
import { accessScopeForUser } from "@shared/identity/access-scope";

export function freshDatabase() {
  const client = new PGlite();
  const database = drizzle(client);
  return {
    client,
    database,
    migrated: () => migrate(database, { migrationsFolder: "db/migrations" }),
  };
}

/** A field's sealed form, wherever it sits in a row's text. */
const fieldSeal = /sf1\.[0-9a-f]{8}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}/gu;

/**
 * Whether a field sealed at rest in this row's text holds the word (DAR10), opened with the test's
 * own key under whichever field it was sealed for. One that opens under none counts as holding it:
 * a scan never calls a row empty that it could not read.
 */
function sealedHolds(row: string, word: string) {
  const keys = deploymentFieldKeys();
  return (row.match(fieldSeal) ?? []).some((sealed) => {
    for (const field of sealedFields) {
      try {
        return openFieldWith(keys, field, sealed).includes(word);
      } catch {
        // Not this field's: the next.
      }
    }
    return true;
  });
}

/**
 * Every public table with any text column holding this word. A scan, as an auditor would run, that
 * sees inside every field sealed at rest, since `LIKE` on a sealed value matches nothing.
 */
export async function tablesHolding(client: PGlite, word: string) {
  const { rows } = await client.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
  );
  const tables = z
    .array(z.object({ table_name: z.string() }))
    .parse(rows)
    .map((row) => row.table_name);
  const found = await Promise.all(
    tables.map(async (table) => {
      const hits = await client.query(
        `SELECT 1 FROM "${table}" t WHERE t::text LIKE $1 LIMIT 1`,
        [`%${word}%`]
      );
      if (hits.rows.length > 0) return [table];
      const sealed = await client.query(
        `SELECT t::text AS row FROM "${table}" t WHERE t::text LIKE '%sf1.%'`
      );
      return z
        .array(z.object({ row: z.string() }))
        .parse(sealed.rows)
        .some(({ row }) => sealedHolds(row, word))
        ? [table]
        : [];
    })
  );
  return found.flat().toSorted();
}

export async function countRows(client: PGlite, query: string) {
  const { rows } = await client.query(query);
  return z.array(z.object({ n: z.coerce.number() })).parse(rows)[0]?.n ?? 0;
}

interface PersonInput {
  readonly externalId: string;
  readonly word: string;
  readonly market?: string | undefined;
  readonly subjectHash?: string | undefined;
}

/** Someone who has used everything once. */
export async function aPersonWhoUsedEverything(
  {
    client,
    database,
  }: Pick<ReturnType<typeof freshDatabase>, "client" | "database">,
  input: PersonInput
) {
  const { externalId, word } = input;
  const market = input.market ?? "us";
  const subject = input.subjectHash ?? `hash-${externalId}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market,
    method: "channel_sender",
    syntheticEmail: `${externalId}@messaging.invalid`,
  });
  const userId = identity.userId;
  const owner = `better-auth:${userId}`;
  const { workspaceId } = accessScopeForUser(owner);
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId,
    market,
  });
  const trace = `trace-${externalId}`;
  const turn = `turn-${externalId}`;
  const run = async (query: string, values: readonly unknown[] = []) => {
    await client.query(query, [...values]);
  };
  await run(
    `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, trace_id, turn_key, provider_event_id)
     VALUES ($1, 'simulator', 'in', $2, 'received', $3, $4, $5)`,
    [conversationId, `said ${word}`, trace, turn, `event-${externalId}`]
  );
  await run(
    `INSERT INTO conversation_turns (turn_key, conversation_id, market) VALUES ($1, $2, $3)`,
    [turn, conversationId, market]
  );
  await run(
    `INSERT INTO memory_documents (key, content, workspace_id) VALUES ($1, $2, $3)`,
    [`memory-${externalId}`, `1: remembered ${word}`, workspaceId]
  );
  await run(
    `INSERT INTO user_profiles (workspace_id, first_name) VALUES ($1, $2)`,
    [workspaceId, `name ${word}`]
  );
  await run(
    `INSERT INTO workstreams (workspace_id, scope_key, id, revision, last_operation_id, content)
     VALUES ($1, 'scope', $2, 1, 'op', $3)`,
    [workspaceId, randomUUID(), JSON.stringify({ text: `work ${word}` })]
  );
  await run(
    `INSERT INTO scheduled_agent_jobs (workspace_id, created_by_user_id, prompt, conversation_channel, conversation_id, timing)
     VALUES ($1, $2, $3, 'simulator', $4, '{"kind":"once","at":"2099-01-01T00:00:00.000Z"}'::jsonb)`,
    [workspaceId, owner, `every day ${word}`, `thread-${externalId}`]
  );
  await run(
    `INSERT INTO vault_items (id, workspace_id, kind, label, account) VALUES ($1, $2, 'login', $3, 'a')`,
    [randomUUID(), workspaceId, `vault ${word}`]
  );
  await run(
    `INSERT INTO encrypted_secrets (workspace_id, namespace, id, encrypted_value) VALUES ($1, 'vault', $2, $3)`,
    [workspaceId, randomUUID(), `secret ${word}`]
  );
  await run(
    `INSERT INTO chats (session_id, workspace_id, title) VALUES ($1, $2, $3)`,
    [`chat-${externalId}`, workspaceId, `title ${word}`]
  );
  await run(
    `INSERT INTO agent_sessions (session_id, workspace_id, created_by_user_id) VALUES ($1, $2, $3)`,
    [`session-${externalId}`, workspaceId, owner]
  );
  await run(
    `INSERT INTO browser_sessions (session_id, workspace_id, created_by_user_id) VALUES ($1, $2, $3)`,
    [`browser-${externalId}`, workspaceId, owner]
  );
  await run(
    `INSERT INTO browser_traces (session_id, workspace_id, created_by_user_id, task, status, started_at)
     VALUES ($1, $2, $3, $4, 'success', now())`,
    [`browser-${externalId}`, workspaceId, owner, `task ${word}`]
  );
  await run(
    `INSERT INTO browser_image_artifacts (workspace_id, created_by_user_id, root_session_id, worker_session_id, browser_session_id, status, label, storage_pathname, source_kind, idempotency_key)
     VALUES ($1, $2, 'r', 'w', 'b', 'pending', $3, $4, 'viewport', $5)`,
    [
      workspaceId,
      owner,
      `image ${word}`,
      `browser-images/${externalId}`,
      randomUUID(),
    ]
  );
  await run(
    `INSERT INTO third_party_contacts (user_id, recipient_hash) VALUES ($1, $2)`,
    [userId, `contact ${word}`]
  );
  await run(
    `INSERT INTO telemetry_spans (trace_id, span_id, name, started_at, duration_ms, outcome)
     VALUES ($1, $2, 'turn', now(), 1, 'ok')`,
    [trace, randomUUID().slice(0, 16)]
  );
  await run(
    `INSERT INTO delivered_messages (channel, outcome, kind, trace_id, turn_key) VALUES ('simulator', 'native', 'text', $1, $2)`,
    [trace, turn]
  );
  await run(
    `INSERT INTO message_sources (trace_id, source_kind, source_ref) VALUES ($1, 'page', 'ref')`,
    [trace]
  );
  await run(
    `INSERT INTO control_plane_decisions (market, policy_version, outcome, reason, trace_id) VALUES ($1, 'v', 'deny', 'r', $2)`,
    [market, trace]
  );
  await run(
    `INSERT INTO cost_ledger (at, market, port, adapter, kind, subject_ref, unknown_reason) VALUES (now(), $1, 'llm', 'a', 'k', $2, 'none')`,
    [market, subject]
  );
  await run(
    `INSERT INTO channel_onboarding (channel, handle_hash, stage) VALUES ('simulator', $1, 'admitted')`,
    [subject]
  );
  await run(
    `INSERT INTO channel_declines (channel, handle_hash) VALUES ('simulator', $1)`,
    [subject]
  );
  await run(
    `INSERT INTO channel_business_connections (channel, connection_id, owner_hash, enabled, can_reply)
     VALUES ('simulator', $1, $2, true, false)`,
    [randomUUID(), subject]
  );
  await run(
    `INSERT INTO compliance_cases (signal, subject_hash, market, channel, due_at)
     VALUES ('clinician', $1, $2, 'simulator', now() + interval '10 days')`,
    [subject, market]
  );
  return { userId, workspaceId, conversationId, subject, trace, turn, owner };
}
