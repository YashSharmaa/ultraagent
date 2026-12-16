# Database

This directory owns the workspace application tables, the four Better
Auth tables, and the application domain query services. Better Auth uses the
canonical Drizzle client from `db/index.ts`; request paths never create or
migrate tables. Better Auth holds the short session a one-time link opens, the session a web
sign-in opens (a number, then a six-digit code sent to the person's own chat,
kept as an attempt in its `verification` table; decisions FCO1 to FCO12), and a
wallet's OAuth tokens. `web_grants` holds a hash of each one-time link, and goes
with the account.

- `schema/` is the Drizzle source of truth.
- `index.ts` exports the Drizzle client and schema using pooled `DATABASE_URL`
  for request-time access.
- `services/` owns workspace-scoped application queries by domain.
- `drizzle.config.ts` uses `DATABASE_URL_UNPOOLED` for migration commands.
- `migrations/` is generated history. Run `pnpm db:generate` after changing the
  schema and commit the SQL, snapshot, and journal together.

Run `pnpm db:migrate` explicitly for local environments. A deployment runs it from
the `migrate` service in `compose.yaml` on every start, before anything else. The
package command delegates directly to `drizzle-kit migrate`. Migration commands
use `@next/env` to load the same root `.env*` precedence as Next.js; an injected
`DATABASE_URL_UNPOOLED` remains authoritative. Migrations must remain backward
compatible with the replicas still running while a rollout is in progress.

## Control plane tables

`control_plane_overrides` holds validated overrides of `config/control-plane.ts`,
one row per dotted path. `control_plane_override_audit` records actor, path, old
value, new value, reason and time, written in the same transaction. Change them
through `pnpm ctl set` and `pnpm ctl unset`, which validate the whole config first.

`control_plane_decisions` records each deny, approval requirement, named-exception
use and adapter failure: market, port, adapter, rule, policy version, outcome and a
machine reason. It holds identifiers and codes only, never message content.

The services in `services/control-plane.ts` take their database handle as an
argument, because `db/index.ts` validates the whole application environment at
import and `pnpm ctl` must run without it. `db/connect.ts` opens that handle.

## Compliance tables

`compliance_signoffs` holds who signed which obligation, their evidence and when it
ends. A withdrawn one stays, with who withdrew it and why. `compliance_incidents`
holds an operator's short note, the markets and when it was noticed, and its clocks
are not stored: they are read from `config/regimes/` each time. Neither holds anything
anyone wrote to the agent. Each change writes a `control_plane_override_audit` row in
the same transaction, through `services/compliance.ts`. Use `pnpm ctl signoff` and
`pnpm ctl incident`.

## Waitlist and request limits

`waitlist_entries` holds someone who asked on the public page to hear when a place opens: a keyed
hash, the number sealed under the deployment's encryption secret, the country, the market, when,
and a digest of the words they agreed to. It goes at 12 months, when they take it off, or at the
next sweep once its market keeps no list, and a place held or denied never reaches this table.
`waitlist_leads` holds the landing site's list: a keyed hash of the email, the email and the name
each sealed under the deployment's encryption secret, a digest of the words agreed to and when, and
the welcome note's own three columns: when one is due (set only by a join whose words named it),
when it went, and how many sends failed (migration 0115; the sweep's
`agent/lib/messaging/waitlist-welcome.ts` sends it, WLM2, WLM3), and a founder's invite's five:
when it is due, when it went, how many sends failed, the beta invite's id and its code, sealed under
the lead's key until it is mailed (migration 0116; `agent/lib/messaging/waitlist-invite.ts` mails it,
WLM30, WLM31). It goes 12 months after the last join, when the email is taken off, by a founder's removal or when
an account whose profile or sign-in email it is is deleted (`services/waitlist-leads.ts`).
`request_windows` counts tries at the few routes anyone can post to, by a keyed hash of the source,
and a window goes when the next one starts. Neither holds anything anyone wrote to the agent. Use
`services/waitlist.ts` and `services/request-windows.ts`.

## Messaging tables

`conversation_messages` is the canonical transcript, and Eve sessions are disposable.
Inbound and outbound share one id sequence, so "newer" means the same thing in both
directions. The same table does the work that has to be correct across replicas: a
unique `provider_event_id` per channel is the dedupe, `claim_key` and `claimed_at` let
one atomic statement decide who answers a burst, and a unique `idempotency_key` per
conversation means a replayed event cannot message someone twice. `status` records
what happened to each outbound message, including `suppressed` for a reply a newer
message overtook, which the next turn is told about.

`audit_events` is the ledger: append-only under a trigger, one hash chain per person and
retention tier, in closed codes that a check refuses a sentence for. `audit_chain_heads`
serializes its writers. `audit_event_details` holds amounts and payees, encrypted under a
person's key, outside the chain. `audit_subjects` and `audit_subject_keys` are what ties a
person to their rows, and go first at erasure: at once, or at the latest legal floor erasure sets as `destroy_at`, which the retention sweep then honours. `audit_checkpoints`, `audit_checkpoint_heads`
and `audit_checkpoint_anchors` hold each signed checkpoint, what it pinned and where its copy
went. `audit_legal_holds` stops purges. `delivered_messages` and `message_sources` hold a
message's trace, hash and sources, with no words. `telemetry_spans`, `telemetry_points` and
`telemetry_rollups` are the `db` telemetry adapter's. `cost_ledger` and `cost_spend_windows`
are what each call cost and what that adds up to, with an unknown as a null and a reason.
`crisis_referral_counts` is a state, a day and a number.

The application's database role should not own these tables: an owner can turn a trigger off,
and `pnpm ctl audit verify` warns when it does.

`channel_identities` maps a channel's own stable key to a user, a market and a country.
A phone number is stored only when the channel proves possession, because not every
channel has one. `conversations` is one thread on one channel. `conversation_turns`
records each turn's stage timings, closed-set tags and outcome, and holds no content.
`channel_declines` holds a channel, a hash, at most a country and when, when someone is turned away, so
they are told once and nothing else about them is kept. `memory_documents` holds each
user's memory files, with the workspace that owns each one, since its key is a digest.

`consent_records` is one row per consent or withdrawal, by keyed hash and code, with no
words. `rights_requests` is the request log, with its clock. `export_links` holds a token's
hash and nothing else about it. `erasure_receipts` holds signed receipts that name nobody.
`statutory_holds` holds what a law's floor keeps past a deletion, each row sealed under its
own key, and nothing in the product reads it. `break_glass_grants` says who may read one
conversation until when. `db/services/erasure.ts` is what deletes a person across all of
it, and `tests/rights/coverage.test.ts` fails on any new table until it says what a
deletion does to that table.

An identity also holds the result of an age question with its method and never what
they answered, and how they can be reached otherwise, which is a route and not a joined
account. `conversations.crisis_until` is the only trace of a crisis pause: no turn's record
says so. `compliance_cases` holds a closed code, a keyed hash and dates for a sign of work
on patients, and `third_party_contacts` holds a keyed hash of who has already been told who
is writing. `scheduled_agent_jobs.say` is what a reminder says, and is why it needs no model.
A schedule's owner is a principal, `better-auth:<id>`, where everything else names the account.

The services in `services/messaging.ts` take their database handle as an argument, and
every write replicas can race on is a single statement.

## The prompt registry's ledger

`session_words` holds the keyed digest of each paragraph the door hands a session, a person's own
since batch 7b's cold check (PRG257) as well as one no person writes into, never the words:
HMAC-SHA-256 under the ledger's own key, derived from `SUBJECT_HASH_KEY`, which lives outside the
database (PRG266). One row per conversation and digest, with that session's conversation, so the
conversation's deletion takes it; `seen_at` is when the door last handed it or the gate last found
it on a call, the retention job takes it 40 days after that, and a stretch's forget takes each one
seen in that stretch. The gate counts a paragraph on a call whose digest it lacks for that call's
conversation (PRG261). Use `services/session-words.ts` (registry batch 7b, decision PRG246), whose
writer only the door's port and whose reader only the composition may call, and no other file may
write the table (`local-registry/table-writers`).

## Adopting an existing database

Migration `0000` supports both an empty database and one containing the tables
formerly created at request time. It preserves the existing text timestamp and
identifier representation, adds missing chat usage columns with safe defaults,
and installs new foreign keys and checks as `NOT VALID` when a table already
exists. PostgreSQL enforces those constraints for new writes immediately without
rejecting the deployment because of an unknown historical orphan.

Migration `0001` adopts the singular `user`, `session`, `account`, and
`verification` tables managed from `db/services/auth/index.ts`. It preserves the
existing `timestamptz` representation and rows, safely adds the nullable
phone-number plugin fields when absent, and installs the indexes used by Better
Auth. The runtime now assumes versioned migrations have run before requests are
served.

Before validating historical rows, back up the database and audit the pending
constraints:

```sql
SELECT conrelid::regclass AS table_name, conname
FROM pg_constraint
WHERE NOT convalidated
  AND connamespace = 'public'::regnamespace
ORDER BY 1, 2;
```

Repair any reported ownership or value violations, then validate each listed
constraint in a controlled maintenance step:

```sql
ALTER TABLE <table_name> VALIDATE CONSTRAINT <constraint_name>;
```

Validation is intentionally not automatic in the first deployment because it
scans existing rows and could turn unknown legacy drift into a production build
failure. Once all constraints are validated, their definitions already match
the canonical Drizzle schema; no data rewrite or separate Better Auth migration
is required outside the versioned Drizzle path.
