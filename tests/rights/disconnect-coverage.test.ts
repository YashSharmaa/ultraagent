/**
 * The rights coverage test's disconnect axis (MC-06, W-45, decision RR12): every table in the
 * schema says what a disconnect does to it, so a new one fails here until someone says, as the
 * deletion axis in `coverage.test.ts` does for "delete everything". Then a made-up account with a
 * copy of what it connected in every store that can hold one is disconnected on a real SQL engine:
 * 0 copies are left, nothing of another account or another person is touched, and the receipt
 * names each store with its count.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { getTableName, is } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import * as schema from "@db/schema";
import { rightsCopySchema } from "@core/rights/copy";
import {
  disconnectReceiptLines,
  disconnectStores,
  receiptCounts,
} from "@core/rights/disconnect";
import type {
  DisconnectReceipt,
  DisconnectStore,
} from "@core/rights/disconnect";
import {
  deleteConnectorCopies,
  deleteWorkThatHeld,
  grantCopiesOf,
} from "@db/services/disconnect";
import { applyTreeSchema } from "../helpers/living-world";
import { aPersonWhoUsedEverything, countRows, tablesHolding } from "./fixtures";

/** Goes with the grant's own row, by a cascade this test reads from the database. */
const withTheGrant = new Map<string, DisconnectStore>([
  ["connector_consents", "grant"],
  // A watch on their inbox for its push: a keyed hash and a counter, stopped at Google first (GPU7).
  ["mail_push_watches", "grant"],
  ["work_drafts", "drafts"],
  ["work_style_notes", "style_note"],
]);

/** What the disconnect deletes itself, by provider, and the store its receipt names it under. */
const byTheDisconnect = new Map<string, DisconnectStore>([
  ["connector_accounts", "grant"],
  ["connector_attempts", "grant"],
  ["link_confirmations", "grant"],
  ["work_cards", "inbox_cards"],
  ["filed_items", "filed_mail"],
  ["monitors", "watches"],
  ["deal_flow_runs", "deal_flow"],
  ["deal_flow_decks", "deal_flow"],
  ["portfolio_chases", "portfolio_chases"],
  ["portfolio_chase_rows", "portfolio_chases"],
  ["trips", "offered_trips"],
  ["trip_expenses", "offered_trips"],
  ["background_tasks", "work"],
  ["task_evidence", "work"],
  // A routine's runs that read it, by the tools each read through (F49).
  ["scheduled_agent_runs", "routine_runs"],
  // A code project their data was brought into ends whole (HX167, `forgetWorkspaceOfAccount`).
  ["compute_projects", "code_projects"],
  ["compute_snapshots", "code_projects"],
  ["compute_jobs", "code_projects"],
  ["compute_machines", "code_projects"],
  // Field round 2: orders followed from its mail (C3, PU-8), and what they added to a team from
  // that store (B9, TMK9).
  ["followed_orders", "followed_orders"],
  ["team_items", "team_items"],
]);

/**
 * What can hold something a read showed and stays, each for its reason, which the receipt says
 * in its "stays" line. Each is theirs to have gone by "forget X" or "delete everything".
 */
const staysOnPurpose = new Map([
  [
    "code_recipe_run_files",
    "which recipe run read which file they sent, by keyed folder: their files stay on a disconnect (HX167)",
  ],
  [
    "compute_job_files",
    "which job received which file they sent, by keyed folder: their files stay on a disconnect (HX167)",
  ],
  [
    "memory_documents",
    "a memory line holding what a read showed is kept only on their yes",
  ],
  ["workstreams", "ongoing work they asked to carry, kept on the same yes"],
  [
    "made_files",
    "a page, file or picture made on their ask, already sent to them",
  ],
  [
    "made_file_copies",
    "where a made thing went, by its message's and their store file's ids and each send's own key, never a word: their store's file is theirs, and a forget of the thing reaches it (FGT8, FGT13)",
  ],
  [
    "conversation_messages",
    "our replies in their own chat, which forget X reaches",
  ],
  ["errands", "a job they asked for, by its #n, which forget X reaches"],
  ["errand_steps", "the steps of a job they asked for"],
  ["errand_events", "codes of what happened to a job"],
  ["errand_messages", "the messages that belong to a job"],
  ["chains", "a plan they said yes to"],
  ["chain_steps", "what a plan's steps found"],
  ["chain_journal", "codes of a plan"],
  ["living_messages", "a job's card in their chat"],
  ["result_sets", "options a job showed them"],
  ["offers", "what a job offered to do next"],
  ["scheduled_agent_jobs", "a routine they set, in their words"],
  ["automations", "an automation they built by talking"],
  ["automation_runs", "a run's line in code's words"],
  ["action_cards", "a card of next steps for what they sent"],
  ["money_items", "a money row from their words, photos or statements"],
  ["invoices", "an invoice they asked for"],
  [
    "third_party_contacts",
    "keyed hashes of who they sent to, never an address",
  ],
  ["agent_mail_sent", "keyed hashes of who mail sent for them went to"],
  ["user_profiles", "their own details, as they gave them"],
  // A record with no words in it.
  [
    "audit_events",
    "the ledger's wordless record that a read or a send happened",
  ],
  ["audit_event_details", "sealed under their own key, with the ledger"],
  ["telemetry_points", "counts with closed labels"],
  ["telemetry_spans", "timings and closed codes"],
  ["cost_ledger", "what a call cost, as codes"],
  // Where their files go: the disconnect puts it back to the default and drops that store's folder
  // id, and their own choice of store stays (B5, DFO1).
  [
    "file_destinations",
    "their choice of where files go, set back to the default for that store",
  ],
]);

const client = new PGlite();
const database = drizzle(client);

function tablesInSchema() {
  return Object.values(schema)
    .filter((value) => is(value, PgTable))
    .map((table) => getTableName(table));
}

/** Every table that cannot hold anything a connected account gave, by elimination, named. */
function cannotHoldItsData() {
  const classified = new Set([
    ...withTheGrant.keys(),
    ...byTheDisconnect.keys(),
    ...staysOnPurpose.keys(),
  ]);
  return tablesInSchema().filter((table) => !classified.has(table));
}

/** Tables named here, at the time of writing, that hold nothing a connected account gave. */
const holdsNoneOfIt = [
  "account",
  "account_pauses",
  "agent_mail_addresses",
  // A mail they wrote to their own address, never a connected account's (EMC1).
  "agent_mail_messages",
  "agent_mail_old_addresses",
  "agent_mail_retired_addresses",
  "agent_mail_senders",
  "agent_sessions",
  "app_asks",
  // Another app's account at the connection service, and its links (the apps round): its own
  // disconnect, never one of our connectors'.
  "app_connect_attempts",
  "app_connections",
  "app_deletions",
  "app_links",
  "app_menu_buttons",
  "app_sessions",
  "audit_chain_heads",
  "audit_checkpoint_anchors",
  "audit_checkpoint_heads",
  "audit_checkpoints",
  "audit_legal_holds",
  "audit_subject_keys",
  "audit_subjects",
  "beta_invites",
  // Round two (R2X6): bookings and payments made on a yes, none from a connected account.
  "booking_attempts",
  "booking_records",
  "pay_ledger",
  "pay_mandates",
  "pay_records",
  "travel_bookings",
  // A conversation's partner offers and asks (WTP1): none from a connected account.
  "travel_offers",
  // Field round 2: an appointment booked on a yes (C2), and a team's own rows (B9): none from a
  // connected account. What they added to a team from a store goes with that store (above).
  "appointment_records",
  "brand_kits",
  "team_invites",
  "team_members",
  "teams",
  "board_states",
  "break_glass_grants",
  "browser_image_artifacts",
  "browser_recipes",
  "browser_sessions",
  "browser_trace_domains",
  "browser_trace_events",
  "browser_traces",
  "care_reminders",
  "care_settings",
  "channel_business_connections",
  "channel_declines",
  "channel_door_events",
  "channel_identities",
  "channel_onboarding",
  "channel_pairing_misses",
  "channel_pairings",
  "channel_profiles",
  "chat_feedback",
  "chats",
  "circle_asks",
  "circle_eta_watches",
  "circle_invites",
  "circle_lines",
  "circle_links",
  "circle_pending",
  "circle_scopes",
  // People messaging (PX): a name, its tries, requests, blocks, groups and which line went to whom,
  // by key and kind. A line's words sit in the receiver's transcript and a thing in made_files,
  // each classified above; none of these holds what a connected account gave.
  "at_names",
  "at_name_tries",
  "circle_requests",
  "circle_blocks",
  "circle_lists",
  "circle_list_members",
  "circle_messages",
  "code_recipe_runs",
  "code_recipes",
  "cohort_retention",
  "compliance_cases",
  "compliance_incidents",
  "compliance_signoffs",
  "compute_reaper_leases",
  "consent_records",
  "control_plane_decisions",
  "control_plane_override_audit",
  "control_plane_overrides",
  "conversation_turns",
  "conversations",
  "cost_daily",
  "cost_monthly",
  "cost_spend_windows",
  "crisis_count_reviews",
  "crisis_referral_counts",
  "delivered_messages",
  "encrypted_secrets",
  "eq_day_counts",
  "erasure_receipts",
  "errand_grants",
  "export_links",
  "feedback_marks",
  "fixed_costs",
  "group_chats",
  "group_context",
  "group_polls",
  "group_reminders",
  "group_split_marks",
  "group_splits",
  "incognito_holds",
  "incognito_windows",
  "invite_names",
  "investor_theses",
  "kpi_daily",
  "kpi_followups_daily",
  "live_handoffs",
  "live_locations",
  "load_15m",
  "load_daily",
  // Two line numbers and a time per memory document, gone with it (F97, RTP6).
  "memory_health_marks",
  // Memory search's vectors, gone with their document (WMS1).
  "memory_vectors",
  "message_sources",
  "money_desks",
  "on_behalf_chats",
  "ops_alert_acks",
  "ops_alert_events",
  "ops_alert_runs",
  "ops_alert_states",
  "outage_notices",
  "outages",
  "pay_details",
  "pay_links",
  "portal_sessions",
  "portfolio_companies",
  "presence_history",
  "presence_points",
  "presence_settings",
  "privacy_choices",
  // The prompt registry (batch 0): product words, the founders' changes and version set codes.
  "prompt_active",
  "prompt_approvals",
  "prompt_audit",
  "prompt_sets",
  "prompt_versions",
  "purchases",
  "recap_choices",
  "request_windows",
  "rights_requests",
  "rollup_watermarks",
  "schedule_runs",
  "send_holds",
  "service_instances",
  "session",
  // Digests of what our code handed a worker's session, never a connected account's (PRG246).
  "session_words",
  "settings",
  "slo_counts_day",
  "slo_counts_hour",
  "slo_counts_minute",
  "span_rollups_day",
  "span_rollups_hour",
  "span_rollups_minute",
  "span_split_accounts_hour",
  "spend_limits",
  "status_checks",
  "status_days",
  "status_incident_updates",
  "status_incidents",
  "status_notices",
  "status_subscribers",
  "statutory_holds",
  "telemetry_rollups",
  "telemetry_rollups_day",
  "telemetry_rollups_minute",
  "turn_cost_daily",
  "turn_tool_counts",
  "urgent_climbs",
  "usage_accounts",
  "usage_days",
  "user",
  "vault_items",
  "vendor_invoices",
  // Our own vendor's ids for what we made there (DVC1), never a connected account's.
  "vendor_items",
  "verification",
  "waitlist_entries",
  // A name and an email from the landing site's waitlist (JWL1), never a connected account's.
  "waitlist_leads",
  // An email domain a founder blocked on that list (WLA9), never a connected account's.
  "waitlist_blocked_domains",
  // A lead's block kept by its keyed hash after it left (WLA17), never a connected account's.
  "waitlist_blocked_leads",
  "web_grants",
  "workspace_memberships",
  "workspaces",
];

async function cascadesFrom(parent: string) {
  const { rows } = await client.query(
    `SELECT child.relname AS child FROM pg_constraint c
     JOIN pg_class child ON child.oid = c.conrelid
     JOIN pg_class parent ON parent.oid = c.confrelid
     WHERE c.contype = 'f' AND c.confdeltype = 'c' AND parent.relname = $1`,
    [parent]
  );
  return z
    .array(z.object({ child: z.string() }))
    .parse(rows)
    .map((row) => row.child);
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
});

afterAll(async () => {
  await client.close();
});

describe("what a disconnect does to every table", () => {
  it("has been said for each, so a new one fails here until someone says", () => {
    expect(cannotHoldItsData().toSorted()).toEqual(holdsNoneOfIt.toSorted());
  });

  it("says a table goes with the grant only where the database cascades it from the grant", async () => {
    const children = await cascadesFrom("connector_accounts");
    expect(
      [...withTheGrant.keys()].filter((table) => !children.includes(table))
    ).toEqual([]);
  });

  it("names a receipt store for everything it deletes, and only stores the receipt knows", () => {
    const stores = new Set<string>(disconnectStores);
    const named = [...withTheGrant.values(), ...byTheDisconnect.values()];
    expect(named.filter((store) => !stores.has(store))).toEqual([]);
  });

  it("gives its reason wherever something stays", () => {
    expect([...staysOnPurpose].filter(([, why]) => why.length < 10)).toEqual(
      []
    );
  });
});

// A made-up account, with a copy of what it connected in every store that can hold one ----------

const day = 86_400_000;
const later = new Date(Date.now() + 2 * day).toISOString();

async function run(query: string, values: readonly unknown[] = []) {
  await client.query(query, [...values]);
}

/** The ids a `RETURNING id` handed back. */
function idsOf(result: { readonly rows: unknown }) {
  return z.array(z.object({ id: z.string() })).parse(result.rows);
}

async function connected(
  person: Awaited<ReturnType<typeof aPersonWhoUsedEverything>>,
  provider: string,
  mark: string
) {
  const { userId, workspaceId, conversationId, subject, owner } = person;
  await run(
    `INSERT INTO connector_accounts (user_id, provider, subject_hash, market, abilities, sealed_key, sealed_access, access_expires_at)
     VALUES ($1, $2, $3, 'us', '{mail.read}', 'k', 'a', $4)`,
    [userId, provider, subject, later]
  );
  await run(
    `INSERT INTO connector_consents (user_id, provider, consented_at) VALUES ($1, $2, now())`,
    [userId, provider]
  );
  await run(
    `INSERT INTO mail_push_watches (user_id, provider, address_hash, market, history_id, expires_at, renewed_at)
     VALUES ($1, $2, $3, 'us', '1', $4, now())`,
    [userId, provider, `hash ${mark}`, later]
  );
  await run(
    `INSERT INTO work_drafts (user_id, provider, conversation_id, "to", cc, subject, body, expires_at)
     VALUES ($1, $2, $3, '{}', '{}', $4, $4, $5)`,
    [userId, provider, conversationId, `draft ${mark}`, later]
  );
  await run(
    `INSERT INTO work_style_notes (user_id, provider, note) VALUES ($1, $2, $3)`,
    [userId, provider, JSON.stringify({ greeting: `hi ${mark}` })]
  );
  await run(
    `INSERT INTO connector_attempts (link_hash, user_id, provider, subject_hash, market, abilities, expires_at)
     VALUES ($1, $2, $3, $4, 'us', '{mail.read}', $5)`,
    [randomUUID(), userId, provider, subject, later]
  );
  await run(
    `INSERT INTO link_confirmations (id, user_id, kind, code_hash, expires_at, provider, sealed_grant)
     VALUES ($1, $2, 'connector', 'c', $3, $4, $5)`,
    [randomUUID(), userId, later, provider, `grant ${mark}`]
  );
  await run(
    `INSERT INTO work_cards (tag, kind, user_id, scope_user_id, workspace_id, conversation_id, market, subject_hash, provider, card, expires_at)
     VALUES ($1, 'inbox', $2, $3, $4, $5, 'us', $6, $7, $8, $9)`,
    [
      `t${randomUUID().slice(0, 6)}`,
      userId,
      owner,
      workspaceId,
      conversationId,
      subject,
      provider,
      JSON.stringify({ rows: [`thread ${mark}`] }),
      later,
    ]
  );
  const mailbox = provider === "google" ? {} : { mailbox: provider };
  await run(
    `INSERT INTO monitors (workspace_id, created_by_user_id, market, conversation_channel, conversation_id, kind, label, target, next_check_at, expires_at)
     VALUES ($1, $2, 'us', 'simulator', $3, 'reply', $4, $5, now(), $6)`,
    [
      workspaceId,
      owner,
      conversationId,
      `reply ${mark}`,
      JSON.stringify({ kind: "reply", from: "sam@example.com", ...mailbox }),
      later,
    ]
  );
  const [run1] = idsOf(
    await client.query(
      `INSERT INTO deal_flow_runs (tag, user_id, conversation_id, market, subject_hash, provider, since, expires_at)
       VALUES ($1, $2, $3, 'us', $4, $5, now(), $6) RETURNING id`,
      [
        `d${randomUUID().slice(0, 6)}`,
        userId,
        conversationId,
        subject,
        provider,
        later,
      ]
    )
  );
  await run(
    `INSERT INTO deal_flow_decks (run_id, message_id, thread_id, file_name, sender, subject, received_at)
     VALUES ($1, 'm', 't', 'deck.pdf', $2, $2, now())`,
    [run1?.id, `deck ${mark}`]
  );
  const [chase] = idsOf(
    await client.query(
      `INSERT INTO portfolio_chases (tag, user_id, conversation_id, market, subject_hash, provider, month, since, expires_at)
       VALUES ($1, $2, $3, 'us', $4, $5, '2026-11', now(), $6) RETURNING id`,
      [
        `p${randomUUID().slice(0, 6)}`,
        userId,
        conversationId,
        subject,
        provider,
        later,
      ]
    )
  );
  await run(
    `INSERT INTO portfolio_chase_rows (chase_id, place, company, domain) VALUES ($1, 1, $2, 'example.com')`,
    [chase?.id, `company ${mark}`]
  );
  // Work that held one of its tools, with what it read: one finished, and one the disconnect had
  // just stopped (`endConnectedWork` runs first, so by now it is cancelled).
  const tool = provider === "google" ? "gmail-search" : "outlook-search";
  for (const status of ["done", "cancelled"]) {
    const id = randomUUID();
    // oxlint-disable-next-line eslint/no-await-in-loop -- Two rows, in order.
    await run(
      `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status, granted_tools, session_id)
       VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'research', $5, $5, $5, 10, $6, 1000, 'trace', $7, $8, $9)`,
      [
        id,
        conversationId,
        userId,
        subject,
        `job ${mark}`,
        later,
        status,
        JSON.stringify([tool]),
        `worker-${id}`,
      ]
    );
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await run(
      `INSERT INTO task_evidence (task_id, id, kind, source, text) VALUES ($1, 'e1', 'tool_result', 'connector_read', $2)`,
      [id, `read ${mark}`]
    );
  }
  // A routine whose run read it through that tool: the run kept what it read, and the routine
  // kept a state from it for the next run (F49).
  const [routine] = idsOf(
    await client.query(
      `INSERT INTO scheduled_agent_jobs (workspace_id, created_by_user_id, prompt, conversation_channel, conversation_id, timing, state)
       VALUES ($1, $2, 'every morning, my mail', 'simulator', $3, '{"kind":"once","at":"2099-01-01T00:00:00.000Z"}'::jsonb, $4) RETURNING id`,
      [workspaceId, owner, conversationId, `state ${mark}`]
    )
  );
  await run(
    `INSERT INTO scheduled_agent_runs (job_id, scheduled_for, status, outcome, read_tools)
     VALUES ($1, now(), 'completed', $2, $3)`,
    [
      routine?.id,
      JSON.stringify({ text: `run ${mark}` }),
      JSON.stringify([tool]),
    ]
  );
  if (provider !== "google") return;
  // Gmail alone is looked through for these (WT8): a filed bill, its follow-up, an offered trip.
  const [filed] = idsOf(
    await client.query(
      `INSERT INTO filed_items (user_id, kind, source_id, facts, received_at, expires_at)
       VALUES ($1, 'bill', $2, $3, now(), $4) RETURNING id`,
      [
        userId,
        `gmail:${randomUUID().slice(0, 8)}`,
        JSON.stringify({ vendor: `bill ${mark}` }),
        later,
      ]
    )
  );
  await run(
    `INSERT INTO monitors (workspace_id, created_by_user_id, market, conversation_channel, conversation_id, kind, label, target, next_check_at, expires_at)
     VALUES ($1, $2, 'us', 'simulator', $3, 'filed', $4, $5, now(), $6)`,
    [
      workspaceId,
      owner,
      conversationId,
      `follow ${mark}`,
      JSON.stringify({ kind: "filed", itemId: filed?.id, watch: "bill" }),
      later,
    ]
  );
  await run(
    `INSERT INTO monitors (workspace_id, created_by_user_id, market, conversation_channel, conversation_id, kind, label, target, next_check_at, expires_at)
     VALUES ($1, $2, 'us', 'simulator', $3, 'calendar', $4, $5, now(), $6)`,
    [
      workspaceId,
      owner,
      conversationId,
      `event ${mark}`,
      JSON.stringify({
        kind: "calendar",
        calendarId: "primary",
        eventId: "e1",
      }),
      later,
    ]
  );
  await run(
    `INSERT INTO trips (conversation_id, user_id, market, channel, subject_hash, status, source, source_key, title, legs, zone, starts_at, ends_at)
     VALUES ($1, $2, 'us', 'simulator', $3, 'offered', 'mail', $4, $5, '[]', 'UTC', now(), $6)`,
    [conversationId, userId, subject, filed?.id, `trip ${mark}`, later]
  );
  // Field round 2: an order followed from this mailbox (C3), and a file of theirs in this store
  // that a team of theirs lists (B9).
  await run(
    `INSERT INTO followed_orders (id, user_id, market, store, country, order_id, stage, record, mail_provider)
     VALUES ($1, $2, 'us', 'ebay', 'US', $3, 'ordered', $4, $5)`,
    [
      randomUUID(),
      userId,
      `o${randomUUID().slice(0, 6)}`,
      JSON.stringify({ items: [`order ${mark}`] }),
      provider,
    ]
  );
  const [team] = idsOf(
    await client.query(
      `INSERT INTO teams (name, market) VALUES ('Sales', 'us') RETURNING id`
    )
  );
  await run(
    `INSERT INTO team_items (team_id, user_id, kind, ref, store, title) VALUES ($1, $2, 'file', $3, $4, $5)`,
    [team?.id, userId, randomUUID(), provider, `deck ${mark}`]
  );
}

/** What of theirs is not from a connected account at all, which nothing here may touch. */
async function theirOwn(
  person: Awaited<ReturnType<typeof aPersonWhoUsedEverything>>,
  mark: string
) {
  const { userId, workspaceId, conversationId, subject, owner } = person;
  await run(
    `INSERT INTO monitors (workspace_id, created_by_user_id, market, conversation_channel, conversation_id, kind, label, target, next_check_at, expires_at)
     VALUES ($1, $2, 'us', 'simulator', $3, 'page', $4, $5, now(), $6)`,
    [
      workspaceId,
      owner,
      conversationId,
      `page ${mark}`,
      JSON.stringify({
        kind: "page",
        url: "https://example.com",
        when: "changes",
      }),
      later,
    ]
  );
  await run(
    `INSERT INTO trips (conversation_id, user_id, market, channel, subject_hash, status, source, source_key, title, legs, zone, starts_at, ends_at)
     VALUES ($1, $2, 'us', 'simulator', $3, 'active', 'forward', $4, $5, '[]', 'UTC', now(), $6)`,
    [conversationId, userId, subject, randomUUID(), `own trip ${mark}`, later]
  );
  const id = randomUUID();
  await run(
    `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status, granted_tools)
     VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'research', $5, $5, $5, 10, $6, 1000, 'trace', 'done', '["web-search"]')`,
    [id, conversationId, userId, subject, `own job ${mark}`, later]
  );
  await run(
    `INSERT INTO task_evidence (task_id, id, kind, source, text) VALUES ($1, 'e1', 'tool_result', 'search', $2)`,
    [id, `own read ${mark}`]
  );
}

/** Each store's rows of this person's account at this provider, as the test planted them. */
async function copiesOf(userId: string, provider: string, mark: string) {
  const owner = `better-auth:${userId}`;
  const queries = {
    connector_accounts: `SELECT count(*) n FROM connector_accounts WHERE user_id = '${userId}' AND provider = '${provider}'`,
    connector_consents: `SELECT count(*) n FROM connector_consents WHERE user_id = '${userId}' AND provider = '${provider}'`,
    mail_push_watches: `SELECT count(*) n FROM mail_push_watches WHERE user_id = '${userId}' AND provider = '${provider}'`,
    work_drafts: `SELECT count(*) n FROM work_drafts WHERE user_id = '${userId}' AND provider = '${provider}'`,
    work_style_notes: `SELECT count(*) n FROM work_style_notes WHERE user_id = '${userId}' AND provider = '${provider}'`,
    connector_attempts: `SELECT count(*) n FROM connector_attempts WHERE user_id = '${userId}' AND provider = '${provider}'`,
    link_confirmations: `SELECT count(*) n FROM link_confirmations WHERE user_id = '${userId}' AND provider = '${provider}'`,
    work_cards: `SELECT count(*) n FROM work_cards WHERE user_id = '${userId}' AND provider = '${provider}'`,
    filed_items: `SELECT count(*) n FROM filed_items WHERE user_id = '${userId}' AND facts::text LIKE '%${mark}%'`,
    monitors: `SELECT count(*) n FROM monitors WHERE created_by_user_id = '${owner}' AND label LIKE '%${mark}%'`,
    deal_flow_runs: `SELECT count(*) n FROM deal_flow_runs WHERE user_id = '${userId}' AND provider = '${provider}'`,
    deal_flow_decks: `SELECT count(*) n FROM deal_flow_decks WHERE sender LIKE '%${mark}%'`,
    portfolio_chases: `SELECT count(*) n FROM portfolio_chases WHERE user_id = '${userId}' AND provider = '${provider}'`,
    portfolio_chase_rows: `SELECT count(*) n FROM portfolio_chase_rows WHERE company LIKE '%${mark}%'`,
    trips: `SELECT count(*) n FROM trips WHERE user_id = '${userId}' AND title LIKE '%${mark}%'`,
    background_tasks: `SELECT count(*) n FROM background_tasks WHERE user_id = '${userId}' AND label LIKE '%${mark}%'`,
    task_evidence: `SELECT count(*) n FROM task_evidence WHERE text LIKE '%${mark}%'`,
    scheduled_agent_runs: `SELECT count(*) n FROM scheduled_agent_runs WHERE outcome::text LIKE '%${mark}%'`,
    followed_orders: `SELECT count(*) n FROM followed_orders WHERE user_id = '${userId}' AND mail_provider = '${provider}'`,
    team_items: `SELECT count(*) n FROM team_items WHERE user_id = '${userId}' AND store = '${provider}'`,
  };
  const counts: Record<string, number> = {};
  for (const [table, query] of Object.entries(queries)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One table at a time.
    const n = await countRows(client, query);
    if (n > 0) counts[table] = n;
  }
  return counts;
}

/** Every row of a person's own that carries this mark, in any public table: a scan, as an auditor's. */
async function anywhere(mark: string) {
  return tablesHolding(client, mark);
}

describe("disconnecting Google from an account with a copy in every store", () => {
  it("leaves 0 copies, touches nothing else, and the receipt names each store", async () => {
    const meera = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "meera-1", word: "meeraword" }
    );
    const sam = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "sam-1", word: "samword" }
    );
    await connected(meera, "google", "meeragoogle");
    await connected(meera, "microsoft", "meeraoutlook");
    await theirOwn(meera, "meeraown");
    await connected(sam, "google", "samgoogle");

    const before = await copiesOf(meera.userId, "google", "meeragoogle");
    // Every store this test plants into holds the account's copy first: all but a code project,
    // which `forgetWorkspaceOfAccount` ends (tested in the workspace's own tests), and a trip's
    // expenses, which go with the trip.
    expect(Object.keys(before).toSorted()).toEqual(
      [...withTheGrant.keys(), ...byTheDisconnect.keys()]
        .filter(
          (table) => !table.startsWith("compute_") && table !== "trip_expenses"
        )
        .toSorted()
    );
    const outlook = await copiesOf(meera.userId, "microsoft", "meeraoutlook");
    const ownBefore = await anywhere("meeraown");
    const samBefore = await copiesOf(sam.userId, "google", "samgoogle");
    expect(await anywhere("meeragoogle")).not.toEqual([]);

    const grant = await grantCopiesOf(database, {
      userId: meera.userId,
      provider: "google",
    });
    // What `removeConnectorAccounts` does to the grant's own rows, and its unfinished links.
    await run(
      `DELETE FROM connector_accounts WHERE user_id = $1 AND provider = 'google'`,
      [meera.userId]
    );
    await run(
      `DELETE FROM connector_attempts WHERE user_id = $1 AND provider = 'google'`,
      [meera.userId]
    );
    const afterGrant = await grantCopiesOf(database, {
      userId: meera.userId,
      provider: "google",
    });
    // The before (v0.14.3): a disconnect stopped here, so 11 of the 16 stores planted kept a copy.
    expect(
      Object.keys(
        await copiesOf(meera.userId, "google", "meeragoogle")
      ).toSorted()
    ).toEqual([
      "background_tasks",
      "deal_flow_decks",
      "deal_flow_runs",
      "filed_items",
      "followed_orders",
      "link_confirmations",
      "monitors",
      "portfolio_chase_rows",
      "portfolio_chases",
      "scheduled_agent_runs",
      "task_evidence",
      "team_items",
      "trips",
      "work_cards",
    ]);
    const copies = await deleteConnectorCopies(database, {
      userId: meera.userId,
      provider: "google",
      toolPattern: "^(?:gmail|calendar|contacts|drive|google-tasks)-",
    });

    expect(await copiesOf(meera.userId, "google", "meeragoogle")).toEqual({});
    // An auditor's scan of every table finds nothing of it either.
    expect(await anywhere("meeragoogle")).toEqual([]);
    expect(await copiesOf(meera.userId, "microsoft", "meeraoutlook")).toEqual(
      outlook
    );
    expect(await anywhere("meeraown")).toEqual(ownBefore);
    expect(await copiesOf(sam.userId, "google", "samgoogle")).toEqual(
      samBefore
    );
    // The finished jobs' own sessions are handed back for their framework rows to go.
    expect(copies.workerSessions).toHaveLength(2);

    const { workerSessions: _sessions, ...counted } = copies;
    const receipt: DisconnectReceipt = {
      provider: "Google",
      connected: true,
      deleted: disconnectStores.flatMap((store) => {
        const count =
          store === "grant"
            ? 1 + (counted.grant ?? 0)
            : store === "drafts"
              ? grant.drafts - afterGrant.drafts
              : store === "style_note"
                ? grant.styleNotes - afterGrant.styleNotes
                : store === "sessions"
                  ? 1
                  : (counted[store] ?? 0);
        return count > 0 ? [{ store, count }] : [];
      }),
      vendor: "revoked",
      held: false,
      incomplete: [],
    };
    expect(receiptCounts(receipt)).toEqual({
      grant: 2,
      drafts: 1,
      style_note: 1,
      inbox_cards: 1,
      filed_mail: 1,
      watches: 3,
      deal_flow: 1,
      portfolio_chases: 1,
      offered_trips: 1,
      followed_orders: 1,
      team_items: 1,
      work: 2,
      routine_runs: 1,
      sessions: 1,
    });
    const copy = rightsCopySchema.parse({});
    const lines = disconnectReceiptLines({
      copy,
      receipt,
      vendorLine: "Done, your Google account is disconnected.",
    });
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("Done, your Google account is disconnected.");
    for (const said of [
      "1 copies of drafts I wrote",
      "how you write, as I'd learnt it",
      "1 cards of your inbox or deals",
      "1 trips, bills or deliveries I'd filed from your inbox",
      "3 watches on your mail or calendar",
      "1 deal flow reads",
      "1 portfolio update chases",
      "1 trips I'd offered from your mail",
      "1 orders I was following from your mail",
      "1 files of yours your teams could see",
      "2 jobs that read it, with what they found",
      "1 routine runs that read it, with what they kept",
      "what the AI held of our chats",
    ]) {
      expect(lines[1]).toContain(said);
    }
    expect(lines[2]).toContain("What you asked me to remember");
    expect(lines[3]).toContain("Your Google account itself is untouched");
  });

  it("takes nothing made after a hold's request, in every store it reaches (S2, B2V5)", async () => {
    const nia = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "nia-b2v5", word: "niaword" }
    );
    // Every copy here was made now, after a request a month ago: a reconnected account's own.
    await connected(nia, "google", "niagoogle");
    // Work begun before the request and still open, with a read it made since; and a folder
    // chosen on the account connected again.
    const task = randomUUID();
    await run(
      `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status, granted_tools, session_id, created_at)
       VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'research', 'old job', 'old job', 'old job', 10, $5, 1000, 'trace', 'running', '["gmail-search"]', $6, $7)`,
      [
        task,
        nia.conversationId,
        nia.userId,
        nia.subject,
        later,
        `worker-${task}`,
        new Date(Date.now() - 40 * day).toISOString(),
      ]
    );
    await run(
      `INSERT INTO task_evidence (task_id, id, kind, source, text) VALUES ($1, 'late', 'tool_result', 'connector_read', 'read niagoogle late')`,
      [task]
    );
    await run(
      `INSERT INTO file_destinations (user_id, store, folder_id) VALUES ($1, 'google-drive', 'folder-niagoogle')
       ON CONFLICT (user_id) DO UPDATE SET store = 'google-drive', folder_id = 'folder-niagoogle', updated_at = now()`,
      [nia.userId]
    );
    const before = await copiesOf(nia.userId, "google", "niagoogle");
    const copies = await deleteConnectorCopies(database, {
      userId: nia.userId,
      provider: "google",
      toolPattern: "^(?:gmail|calendar|contacts|drive|google-tasks)-",
      madeBy: new Date(Date.now() - 30 * day),
    });
    expect(
      await copiesOf(nia.userId, "google", "niagoogle"),
      "a hold's release took a store's rows made after the deletion was asked"
    ).toEqual(before);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM file_destinations WHERE user_id = '${nia.userId}' AND folder_id = 'folder-niagoogle'`
      ),
      "a hold's release put back a folder chosen after the deletion was asked"
    ).toBe(1);
    const { workerSessions, ...counted } = copies;
    expect(workerSessions).toEqual([]);
    expect(
      Object.entries(counted).filter(([, count]) => count > 0),
      "a hold's release counted rows made after the deletion was asked"
    ).toEqual([["work", 1]]); // The old job alone, whose reads by the request would have gone.
  });

  it("deletes only the provider's own when another account stays connected elsewhere", async () => {
    const ravi = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "ravi-1", word: "raviword" }
    );
    await connected(ravi, "google", "ravigoogle");
    await connected(ravi, "microsoft", "ravioutlook");
    const google = await copiesOf(ravi.userId, "google", "ravigoogle");
    // What `removeConnectorAccounts` does for every account at the provider.
    await run(
      `DELETE FROM connector_accounts WHERE user_id = $1 AND provider = 'microsoft'`,
      [ravi.userId]
    );
    await run(
      `DELETE FROM connector_attempts WHERE user_id = $1 AND provider = 'microsoft'`,
      [ravi.userId]
    );
    const copies = await deleteConnectorCopies(database, {
      userId: ravi.userId,
      provider: "microsoft",
      toolPattern: "^outlook-",
    });
    expect(await copiesOf(ravi.userId, "microsoft", "ravioutlook")).toEqual({});
    expect(await copiesOf(ravi.userId, "google", "ravigoogle")).toEqual(google);
    // Outlook files nothing from an inbox and offers no trip: those stores are Gmail's alone.
    expect(copies.filed_mail).toBe(0);
    expect(copies.offered_trips).toBe(0);
  });

  it("takes what a job still winding down read, and leaves its row to end on its own", async () => {
    const asha = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "asha-1", word: "ashaword" }
    );
    const id = randomUUID();
    await run(
      `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status, granted_tools)
       VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'research', 'job', 'job', 'job', 10, $5, 1000, 'trace', 'running', '["calendar-list"]')`,
      [id, asha.conversationId, asha.userId, asha.subject, later]
    );
    await run(
      `INSERT INTO task_evidence (task_id, id, kind, source, text) VALUES ($1, 'e1', 'tool_result', 'connector_read', 'ashaevent'), ($1, 'e2', 'tool_result', 'search', 'ashapage')`,
      [id]
    );
    const copies = await deleteConnectorCopies(database, {
      userId: asha.userId,
      provider: "google",
      toolPattern: "^(?:gmail|calendar|contacts|drive|google-tasks)-",
    });
    expect(copies.work).toBe(1);
    expect(copies.workerSessions).toEqual([]);
    expect(await tablesHolding(client, "ashaevent")).toEqual([]);
    expect(await tablesHolding(client, "ashapage")).toEqual(["task_evidence"]);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM background_tasks WHERE id = '${id}'`
      )
    ).toBe(1);
  });

  // OWN2: what `records` counted of their records goes as a read does, on each provider that holds
  // what it reads, and on a held Outlook's disconnect too. Their page reads stay.
  it.each([
    ["google", "^(?:gmail|calendar|contacts|drive|google-tasks)-|^tally$"],
    ["microsoft", "^(?:outlook|teams)-|^tally$"],
    ["hubspot", "^(?:crm|marketing)-|^tally$"],
  ] as const)(
    "takes what records counted for a job still winding down, on %s's disconnect",
    async (provider, toolPattern) => {
      const word = `nia${provider}`;
      const nia = await aPersonWhoUsedEverything(
        { client, database },
        { externalId: `nia-${provider}`, word: `${word}word` }
      );
      const id = randomUUID();
      await run(
        `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status, granted_tools)
         VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'connector', 'job', 'job', 'job', 10, $5, 1000, 'trace', 'running', '["tally","finish_task"]')`,
        [id, nia.conversationId, nia.userId, nia.subject, later]
      );
      await run(
        `INSERT INTO task_evidence (task_id, id, kind, source, text) VALUES ($1, 'r1', 'connector', 'connector_records', $2), ($1, 'e2', 'tool_result', 'search', $3)`,
        [id, `${word}records`, `${word}page`]
      );
      await deleteConnectorCopies(database, {
        userId: nia.userId,
        provider,
        toolPattern,
      });
      expect(await tablesHolding(client, `${word}records`)).toEqual([]);
      expect(await tablesHolding(client, `${word}page`)).toEqual([
        "task_evidence",
      ]);
    }
  );

  // The step's cold check: a held Outlook's disconnect took only open jobs' reads, so a connector
  // part that had finished while its plan waited on research kept its roster in its report and its
  // judged claims, and the one answer still listed it. It reaches as our own grant's does now.
  it("takes what work read and found through a held Outlook, open or finished, as our own grant's disconnect does", async () => {
    const omar = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "omar-1", word: "omarword" }
    );
    const root = randomUUID();
    const part = randomUUID();
    const open = randomUUID();
    await run(
      `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status, granted_tools)
       VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'research', 'plan', 'job', 'job', 10, $5, 1000, 'trace', 'running', '["web_search"]')`,
      [root, omar.conversationId, omar.userId, omar.subject, later]
    );
    await run(
      `INSERT INTO background_tasks (id, parent_id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status, granted_tools, report, judged)
       VALUES ($1, $6, $2, $3, 'us', 'simulator', $4, $6, 'connector', 'People', 'job', '', 10, $5, 1000, 'trace', 'done', '["tally","outlook-search"]', '{"claims":[{"text":"omarhandback","evidence":["r1"]}],"could_not_check":[]}', '{"kept":[{"text":"omarjudged","evidence":["r1"]}],"hedged":[],"marked":false,"incomplete":false,"couldNotCheck":[],"honest":false}')`,
      [part, omar.conversationId, omar.userId, omar.subject, later, root]
    );
    await run(
      `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status, granted_tools, report)
       VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'connector', 'job', 'job', 'job', 10, $5, 1000, 'trace', 'running', '["tally","outlook-search"]', '{"claims":[{"text":"omaropenhandback","evidence":["r3"]}],"could_not_check":[]}')`,
      [open, omar.conversationId, omar.userId, omar.subject, later]
    );
    await run(
      `INSERT INTO task_evidence (task_id, id, kind, source, text) VALUES ($1, 'r1', 'connector', 'connector_records', 'omarrecords'), ($2, 'r3', 'connector', 'connector_read', 'omarmail'), ($2, 'stood-1', 'stood_claims', 'judge', '{"claims":[{"text":"omarstood","evidence":["r3"]}],"seen":["r3"]}'), ($3, 'e3', 'tool_result', 'search', 'omarpage')`,
      [part, open, root]
    );
    const gone = await deleteWorkThatHeld(database, {
      userId: omar.userId,
      toolPattern: "^(?:outlook|teams)-|^tally$",
    });
    expect(gone.work).toBe(2);
    for (const word of [
      "omarrecords",
      "omarhandback",
      "omarjudged",
      "omarmail",
      "omarstood",
      "omaropenhandback",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One word at a time.
      expect({ word, in: await tablesHolding(client, word) }).toEqual({
        word,
        in: [],
      });
    }
    // The plan's research part, which held none of its tools, keeps what it read.
    expect(await tablesHolding(client, "omarpage")).toEqual(["task_evidence"]);
  });

  // Cold verifier v1: what stood on a first pass (kept by the judge for the retry, R8) and the
  // hand-back on the row can carry a mailbox's words, and stayed after the disconnect (SX13).
  it("takes what stood and the hand-back of a job still winding down, with its reads", async () => {
    const tara = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "tara-1", word: "taraword" }
    );
    const id = randomUUID();
    await run(
      `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status, granted_tools, retry_used, report)
       VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'research', 'job', 'job', 'job', 10, $5, 1000, 'trace', 'running', '["gmail-search"]', true, '{"claims":[{"text":"tarahandback","evidence":["e1"]}],"could_not_check":[]}')`,
      [id, tara.conversationId, tara.userId, tara.subject, later]
    );
    await run(
      `INSERT INTO task_evidence (task_id, id, kind, source, text) VALUES ($1, 'e1', 'tool_result', 'connector_read', 'taramail'), ($1, 'stood-1', 'stood_claims', 'judge', '{"claims":[{"text":"tarastood","evidence":["e1"]}],"seen":["e1"]}'), ($1, 'e2', 'tool_result', 'search', 'tarapage')`,
      [id]
    );
    await deleteConnectorCopies(database, {
      userId: tara.userId,
      provider: "google",
      toolPattern: "^(?:gmail|calendar|contacts|drive|google-tasks)-",
    });
    expect(await tablesHolding(client, "taramail")).toEqual([]);
    expect(await tablesHolding(client, "tarastood")).toEqual([]);
    expect(await tablesHolding(client, "tarahandback")).toEqual([]);
    expect(await tablesHolding(client, "tarapage")).toEqual(["task_evidence"]);
  });

  it("takes a routine's runs that read it, with what they kept: 0 left (F49)", async () => {
    const kiran = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "kiran-1", word: "kiranword" }
    );
    const { workspaceId, owner, conversationId } = kiran;
    const [routine] = idsOf(
      await client.query(
        `INSERT INTO scheduled_agent_jobs (workspace_id, created_by_user_id, prompt, conversation_channel, conversation_id, timing, state)
         VALUES ($1, $2, 'every morning, my calendar', 'simulator', $3, '{"kind":"once","at":"2099-01-01T00:00:00.000Z"}'::jsonb, 'kiranstate') RETURNING id`,
        [workspaceId, owner, conversationId]
      )
    );
    const runs: readonly (readonly [string, string, readonly string[]])[] = [
      ["completed", "kirancalendar", ["calendar-list"]],
      ["dead_letter", "kiranunsure", ["*"]],
      ["running", "kiranrunning", ["gmail-search"]],
      ["completed", "kiranoutlook", ["outlook-search"]],
      ["completed", "kiranweb", []],
    ];
    for (const [at, [status, mark, tools]] of runs.entries()) {
      // Each run is its own occurrence, a minute apart: a routine has one run per time it was due
      // (`scheduled_agent_runs_occurrence_idx`), and five `now()`s can fall in one millisecond.
      // oxlint-disable-next-line eslint/no-await-in-loop -- A few rows, in order.
      await run(
        `INSERT INTO scheduled_agent_runs (job_id, scheduled_for, status, outcome, read_tools, worker_session_id)
         VALUES ($1, now() - $6::int * interval '1 minute', $2, $3, $4, $5)`,
        [
          routine?.id,
          status,
          JSON.stringify({ text: mark }),
          JSON.stringify(tools),
          `routine-session-${String(at)}`,
          at,
        ]
      );
    }
    const copies = await deleteConnectorCopies(database, {
      userId: kiran.userId,
      provider: "google",
      toolPattern: "^(?:gmail|calendar|contacts|drive|google-tasks)-",
    });
    expect(copies.routine_runs).toBe(3);
    // 0 left of what a run that read it kept, and the routine keeps nothing of it either.
    const words = [
      "kirancalendar",
      "kiranunsure",
      "kiranrunning",
      "kiranstate",
    ];
    const held = await Promise.all(
      words.map(async (gone) => ({
        gone,
        holding: await tablesHolding(client, gone),
      }))
    );
    expect(held).toEqual(words.map((gone) => ({ gone, holding: [] })));
    // The run still going keeps its row to end on its own; another account's and a web-only run stay.
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM scheduled_agent_runs WHERE job_id = '${routine?.id ?? ""}' AND status = 'running'`
      )
    ).toBe(1);
    expect(await tablesHolding(client, "kiranoutlook")).toEqual([
      "scheduled_agent_runs",
    ]);
    expect(await tablesHolding(client, "kiranweb")).toEqual([
      "scheduled_agent_runs",
    ]);
    // A finished run's worker session is handed back for its framework rows to go.
    expect(copies.workerSessions.toSorted()).toEqual([
      "routine-session-0",
      "routine-session-1",
    ]);
  });
});
