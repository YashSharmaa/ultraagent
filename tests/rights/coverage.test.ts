/**
 * A table holding something about a person that a deletion does not know of is the failure this
 * whole design exists to prevent, and the way it happens is someone adding a table. So every
 * table in the schema is classified here, and a new one fails until someone says what a deletion
 * does to it. The classes are checked against the database itself and not taken on trust.
 */
import { existsSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { getTableName, is } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { counterLabelList } from "@core/telemetry/counters";
import * as schema from "@db/schema";
import { applyTreeSchema } from "../helpers/living-world";

/** `eraseSubjectRows` takes these itself, by a hash, or a thread or trace of theirs. */
const takenDirectly = new Set([
  "beta_invites",
  "channel_declines",
  "channel_onboarding",
  "channel_business_connections",
  "compliance_cases",
  "conversation_messages",
  "conversation_turns",
  "control_plane_decisions",
  "cost_ledger",
  "cost_spend_windows",
  "delivered_messages",
  "message_sources",
  "on_behalf_chats",
  // A sign-up page's visit their chat claimed or proved, by their hash (FI1), and the first name
  // an invite of theirs showed, by the invites they made (FI6).
  "portal_sessions",
  "invite_names",
  "telemetry_spans",
  // Usage counts by a purpose-made ref over their subject hash and their account (OV8): taken by
  // identity and by person, in the same deletion, and again ten minutes later (D13).
  "usage_accounts",
  "usage_days",
  "user",
  "verification",
  "waitlist_entries",
  // A name and an email left on the landing site's waitlist under an email the account knows them
  // by, found by the list's own keyed hash (`forgetWaitlistLeads`, JWL9).
  "waitlist_leads",
  // A founder's block kept by that keyed hash after the entry went (WLA17), taken the same way.
  "waitlist_blocked_leads",
  "workspaces",
]);

/** These go with the account or the workspace, by a foreign key this test reads. */
const goesWithThem = new Set([
  "account",
  // The registry's ledger at the model's door: a digest of each text the door handed a session no
  // person writes into, never its words, with that session's conversation (PRG246).
  "session_words",
  // A settled turn's tool counts, codes and numbers only, with its turn (TOOL-TURN-COUNTS, IN16).
  "turn_tool_counts",
  // The Mini App (9D): its one-time links and sessions, by hash only, each chat's menu button, and
  // a deletion asked for from it, which holds steps and counts and no words.
  "app_asks",
  "app_links",
  "app_sessions",
  "app_menu_buttons",
  "app_deletions",
  // A link of theirs to connect another app, hashed, with the person (the apps round).
  "app_connect_attempts",
  // The agent's own address and what it filed, and the groups it is in for them (wave 4, C).
  "agent_mail_addresses",
  // An address they changed away from, still receiving for 30 days (AMH3).
  "agent_mail_old_addresses",
  "agent_mail_senders",
  // Mail sent for them, kept as keyed hashes of who it went to so a reply finds them (AM12).
  "agent_mail_sent",
  // A mail they wrote to it taken as a message, with the address its answer goes to (EMC1).
  "agent_mail_messages",
  "filed_items",
  "group_chats",
  "group_context",
  // What the owner carries in a group (8D, GR7 to GR16): polls with counts only, splits with a
  // member's claim kept for the group's hours, reminders, and the owner's own sealed pay details.
  "group_polls",
  "group_reminders",
  "group_splits",
  "group_split_marks",
  "pay_details",
  // Round two (R2X6): a booking's record and its attempts, a partner's travel order, and payments
  // under a mandate with their signed records, each with their account.
  "booking_records",
  "booking_attempts",
  "travel_bookings",
  // A conversation's partner offers, each yes's ask and each booking's home for the sweep (WTP1).
  "travel_offers",
  "pay_mandates",
  "pay_ledger",
  "pay_records",
  // Field round 2: where their files go (B5, DFO1); their team memberships, invites they made,
  // a kit they added and what they added to a team (B9, TMK9; erasure takes them out of every team
  // first, `departAllTeams`); an appointment booked on their yes (C2); and orders they follow (C3).
  "file_destinations",
  "team_members",
  "team_invites",
  "brand_kits",
  "team_items",
  "appointment_records",
  "followed_orders",
  // The money desk (9B, MO12): the desk with its person, money rows and invoices with their person
  // and their conversation; scrubbed by "forget X", in their export, and gone at `expires_at`.
  "money_desks",
  "money_items",
  "invoices",
  // A card of next steps for what came in, and a voice note's list, with their conversation, a day
  // or a week, scrubbed by "forget X" and in their export (8C, AC9).
  "action_cards",
  "agent_sessions",
  // Automations built by talking and countdowns, each run's line in code's words, and whether
  // they want the Sunday recap, with their conversation; scrubbed by "forget X", in their export,
  // and runs gone after 30 days (8B, AT13).
  "automations",
  "automation_runs",
  "recap_choices",
  "background_tasks",
  // Whether they took their board down and when its morning edition went, and a send of theirs
  // waiting out its 20 s, with their conversation; neither holds words (BD1, BD3).
  "board_states",
  "send_holds",
  "browser_image_artifacts",
  "browser_recipes",
  "browser_sessions",
  "browser_trace_domains",
  "browser_trace_events",
  "browser_traces",
  "break_glass_grants",
  "channel_identities",
  // What they go by, their language, how they signed up and from what kind of device, with their
  // identity (FI2, FI3, IMO2).
  "channel_profiles",
  "chats",
  "connector_accounts",
  "connector_attempts",
  // When they agreed at a provider and were told it runs out, with the connection itself (RH10).
  "connector_consents",
  // A watch on their inbox for its push: a keyed hash of its address and Gmail's change counter,
  // with the connection itself, and stopped at Google before it goes (GPU6, GPU7).
  "mail_push_watches",
  "conversations",
  "encrypted_secrets",
  // What we carry for them by its #n, its steps, what happened to it as codes, the messages that
  // belong to it, what finished jobs kept and what we offered (ER1, ER6, ER9, ER10).
  "errand_events",
  "errand_messages",
  "errand_steps",
  "errands",
  // A chain's plan, its steps with what they found, the grants their yes made (N10) and its
  // journal of codes, with their conversation and their errand (8A, CH11).
  "chains",
  "chain_steps",
  "errand_grants",
  "chain_journal",
  "export_links",
  "link_confirmations",
  "live_handoffs",
  // A job's card and a live share's newest point, with their conversation (LM5, LM8).
  "live_locations",
  "living_messages",
  "made_files",
  // Where a made thing went, by each message's id and their store file's id, and each send of it
  // by our own key, with the thing and its conversation (FGT8, FGT13).
  "made_file_copies",
  "memory_documents",
  // The typed health question's mark on a memory document: two line numbers and a time (F97, RTP6).
  "memory_health_marks",
  // Memory search's vectors of each wording, keyed by the document and cascading with it (WMS1).
  "memory_vectors",
  "monitors",
  "offers",
  // The one line owed after an outage, with its conversation; a missed reminder's words only
  // until the line goes, and the row a day after (NL1).
  "outage_notices",
  // A UPI payment handed to their own UPI app through our page, a day, with their conversation
  // and in their export; nothing is paid from here (FN5, FN6).
  "pay_links",
  "scheduled_agent_jobs",
  "scheduled_agent_runs",
  "purchases",
  "result_sets",
  "session",
  "settings",
  "spend_limits",
  "task_evidence",
  "third_party_contacts",
  "user_profiles",
  "vault_items",
  "web_grants",
  // The work desk's cards and the drafts it saved for them, two days each, with their person and
  // conversation, and how they write, with the connection it was learnt from (WK15).
  "work_cards",
  "work_drafts",
  "work_style_notes",
  // The investor desk (8G, IV4 to IV9): a thesis and a portfolio they told us, with their person
  // and on "forget my thesis"; a deal flow run's decks and a chase's rows, our own lines and the
  // facts that stood, with their conversation, on "forget X" and after 14 or 45 days.
  "investor_theses",
  "portfolio_companies",
  "deal_flow_runs",
  "deal_flow_decks",
  "portfolio_chases",
  "portfolio_chase_rows",
  "workspace_memberships",
  "workstreams",
  // One person across channels (8F): a pairing with the home account, a day at most after it
  // settles, and an urgent message watched for a climb, which holds no words (ID1, ID7).
  "channel_pairings",
  "urgent_climbs",
  // The presence store: the newest point of a live share, a day of history they turned on, a
  // parking pin for a day, and their choice, each with the person (LOC1 to LOC5).
  "presence_points",
  "presence_history",
  "presence_settings",
  // Circles and care (9A, CR12): the pair, each line one way with both yeses, the invite while it
  // is open, care reminders, simple mode, spends and times asked, ETA watches, and which lines
  // about someone went to someone else's chat, each with either person by a cascading key.
  "circle_invites",
  "circle_links",
  "circle_scopes",
  "care_reminders",
  "care_settings",
  "circle_asks",
  "circle_eta_watches",
  "circle_lines",
  "circle_pending",
  // People messaging (PX): a day's name tries, requests by name, blocks, mutes and Not nows, named
  // lists with their members, and which person's line went to whom (codes, never words), each with
  // either person by a cascading key.
  "at_name_tries",
  "circle_requests",
  "circle_blocks",
  "circle_lists",
  "circle_list_members",
  "circle_messages",
  // The trip copilot (9C, TR10): a trip's flights, what was said and read of it, and its receipts'
  // facts and pictures, with their conversation; scrubbed by "forget X", in their export, and gone
  // the market's message days after the trip ended.
  "trips",
  "trip_expenses",
  // The coding workspace (decisions AD10, HX24, HX60 to HX64): a project per conversation, its
  // snapshots, its jobs and the machines held for them, and a recipe kept after their yes, each
  // with their conversation.
  "compute_projects",
  "compute_snapshots",
  "compute_jobs",
  // Which job received which kept file of theirs, by keyed folder and time (SF19): with the job's
  // task and the file's conversation.
  "compute_job_files",
  "compute_machines",
  "code_recipes",
  "code_recipe_runs",
  // Which recipe run read which kept file of theirs, by keyed folder and time (SF27): with the run
  // and the file's conversation.
  "code_recipe_run_files",
  // A direct chat's incognito window and what they chose to keep less of, with the person (RR13,
  // RR14): ids and times, and one choice.
  "incognito_windows",
  // A window a legal hold kept, by its times alone, until its words go (finding 120).
  "incognito_holds",
  "privacy_choices",
  // The account paused from a chat of theirs (F51): codes and a time, with the person.
  "account_pauses",
]);

/** What stays, each for a stated reason, and what ends it. The receipt says so. */
const staysOnPurpose = new Map([
  // A team's own row, shared by its members: erasure takes them out of it first (`departAllTeams`),
  // its creator's link is set to null, and the last member out ends it (B9, TMK9).
  ["teams", "a team its other members still share, with no words of theirs"],
  // Another app's account at the connection service whose delete it has not answered: the user
  // is set to null, and the row keeps only the opaque owner id and the sealed account id until
  // the sweep has it deleted there (the apps round, CMCMPCONN6).
  [
    "app_connections",
    "an account still being deleted at the connection service: no user, no words, gone once it answers",
  ],
  // The ledger. No words in it, and the link to a person goes at the latest floor.
  [
    "audit_events",
    "rows end by their own stamp, linked to nobody once the key goes",
  ],
  ["audit_event_details", "go with the subject key"],
  ["audit_subjects", "the link itself, gone at the latest floor"],
  ["audit_subject_keys", "the key itself, gone at the latest floor"],
  ["audit_chain_heads", "no person: a position in a chain"],
  ["audit_checkpoints", "no person: signed roots"],
  ["audit_checkpoint_anchors", "no person: copies of signed roots"],
  ["audit_checkpoint_heads", "no person"],
  ["audit_legal_holds", "counsel's, and a hold outranks the deletion"],
  // A name people found them by, kept with no user (its key set null) for its hold after erasure so
  // nobody can pose as them, then deleted by the sweep (PXL3).
  [
    "at_names",
    "a name held with no user for its hold after erasure, then deleted",
  ],
  // Every assistant address ever given out, as a keyed hash of its local part alone, with no user
  // to cascade from, kept for good so an address once theirs never goes to anyone else (AMH8).
  [
    "agent_mail_retired_addresses",
    "a keyed hash of an address once given, with no user, time or plain handle, so it is never given to anyone else",
  ],
  // The narrow records the receipt names.
  [
    "consent_records",
    "a keyed hash, a code and a time, until the schedule ends it",
  ],
  ["rights_requests", "the request log, which keeps no way back after 30 days"],
  ["erasure_receipts", "names nobody"],
  [
    "statutory_holds",
    "sealed under a floor, with no product access, until held_until",
  ],
  // Nothing about anyone.
  ["telemetry_points", "labels from a closed list that cannot name a person"],
  ["telemetry_rollups", "aggregates"],
  ["schedule_runs", "no person: when each of the deployment's timers last ran"],
  [
    "outages",
    "no person: when the deployment was down and when it recovered, 90 days",
  ],
  ["crisis_referral_counts", "counts by state and nothing else"],
  [
    "crisis_count_reviews",
    "the same counts, and which operator looked at them",
  ],
  ["compliance_signoffs", "about the deployment"],
  // An email domain a founder blocked on the landing site's list (WLA9): a domain, never an address,
  // and no row says whose; it goes when a founder unblocks it.
  [
    "waitlist_blocked_domains",
    "an email domain a founder blocked, never an address",
  ],
  ["compliance_incidents", "about the deployment"],
  ["control_plane_overrides", "about the deployment"],
  ["control_plane_override_audit", "about the deployment"],
  // The prompt registry (batch 0): product words and the founders' changes to them.
  ["prompt_versions", "about the deployment: product words, never a person's"],
  ["prompt_approvals", "about the deployment"],
  ["prompt_active", "about the deployment"],
  ["prompt_audit", "about the deployment"],
  ["prompt_sets", "version set codes and the artifact versions they stand for"],
  // Short-lived, and purged on their own clocks.
  [
    "channel_door_events",
    "a provider's event id, kept for days to spot a repeat",
  ],
  ["request_windows", "a keyed hash of a source, for one hour's rate limit"],
  // Feedback from the chat (FBK8, FBK9, FBK11, FBK18): words a person said yes to sending our team,
  // shown to them whole after code and the decision layer read them for anything that points at
  // someone, and stored with codes and their UTC day only, with no account, subject, chat, trace or
  // time to join on. Their own chat keeps the words they were shown, as it keeps every message, and
  // a forget or an erasure of it takes that copy; the note itself holds nothing a deletion could
  // find it by. Each goes `chatFeedback.keptDays` (180) after its day. The limits' marks are keyed
  // hashes and counts, gone within two days.
  [
    "chat_feedback",
    "words they approved for our team, with no account, chat or time, deleted 180 days after their day",
  ],
  [
    "feedback_marks",
    "a keyed hash of a chat, or of a day and a subject, and a count, gone within two days",
  ],
  [
    "channel_pairing_misses",
    "a keyed hash of a sender and a count of wrong pairing codes, for an hour (ID2)",
  ],
  // Our own status page (MS2 to MS8): about the deployment, and the people who asked for its mail.
  ["status_checks", "about the deployment, kept two days"],
  ["status_days", "counts per component and day"],
  ["status_incidents", "about the deployment"],
  ["status_incident_updates", "about the deployment, in our own words"],
  [
    "status_subscribers",
    "a sealed address tied to no account, which leaves by its own link, unconfirmed ones after 7 days",
  ],
  ["status_notices", "which update went to which subscriber, gone with them"],
  // Money and counts with nobody on them (observability plan 3.3 to 3.8).
  [
    "cost_daily",
    "a day's spend summed over the cell; a deletion moves its person's share to the erased row",
  ],
  [
    "cost_monthly",
    "a month's spend, merged so no row has fewer than 5 people behind it",
  ],
  ["fixed_costs", "about the deployment: its own bills"],
  ["vendor_invoices", "about the deployment: its vendors' invoices"],
  // What we made at a vendor that keeps it, by the vendor's id (DVC1): no user, no words. What it
  // names at the vendor (a speech or a transcript, which may hold a person's words) is deleted there
  // within a day by the clearing job whoever asks, and the row goes a week after (DX).
  [
    "vendor_items",
    "no person: a vendor's id for something we made, deleted there within a day",
  ],
  ["kpi_daily", "aggregates per market and day, merged upward under 5"],
  // The EQ round's counts (EQ17, EQ62, EQ63): a day, a market, a code and a number, read only
  // where 20 or more accounts stand behind them, in the shape of `crisis_referral_counts`.
  [
    "eq_day_counts",
    "counts per day, market and closed code, with no subject, trace or time of day",
  ],
  [
    "kpi_followups_daily",
    "follow-up counts per market and day, read only at 20 accounts or more",
  ],
  ["cohort_retention", "aggregates per cohort, merged upward under 20"],
  ["turn_cost_daily", "aggregates by turn kind and cache state"],
  ["telemetry_rollups_minute", "aggregates of points, with no identifiers"],
  ["telemetry_rollups_day", "aggregates of points, merged upward"],
  ["span_rollups_minute", "aggregates of spans, identifiers stripped"],
  ["span_rollups_hour", "aggregates of spans, identifiers stripped"],
  // How many accounts stood behind a split of spans in an hour: a count, no account (F29, CCO5).
  [
    "span_split_accounts_hour",
    "a count of accounts per split and hour, with no account, trace or word",
  ],
  ["span_rollups_day", "aggregates of spans, merged upward"],
  ["slo_counts_minute", "good and total counts per objective"],
  ["slo_counts_hour", "good and total counts per objective"],
  ["slo_counts_day", "good and total counts per objective"],
  ["load_15m", "load per market per 15 minutes, nobody on it"],
  ["load_daily", "a day's peak per market, nobody on it"],
  ["rollup_watermarks", "no person: how far each rollup has read"],
  ["service_instances", "no person: when each replica booted and stopped"],
  [
    "ops_alert_states",
    "about the deployment: scopes are codes, never a person",
  ],
  ["ops_alert_events", "about the deployment: rule ids, codes and numbers"],
  [
    "ops_alert_acks",
    "about the deployment: rule ids, scope codes and a reason code",
  ],
  ["ops_alert_runs", "no person: when the alert job last ran"],
  ["compute_reaper_leases", "no person: who is running the reaper"],
]);

/**
 * How "forget X" reaches each table (ON-FORGET-STORES, decision MF4), checked like the erasure
 * classes, so a new table fails here until someone says. A forget is not a deletion of everything:
 * it takes one thing, by its words, or a stretch of time (B4), from wherever it is kept.
 *
 * - `word`: a forget pass reaches it by its words, counted under `store` (`forget.rows`). The pass
 *   must exist and the fan-out must call it, and `stretch` says how a forget of a stretch of time
 *   or of this conversation reaches it: rows from the stretch go (`time`), or only rows that say
 *   its words, a standing thing of theirs being theirs to stop by name (`words`).
 * - `stretch`: a forget of a stretch of time or of this conversation reaches it by its time, under
 *   `store` (`forget.rows`), its pass named and called by the fan-out, and a forget of words cannot,
 *   for `why`: the ledger at the model's door, whose keyed digests name no word (PRG266).
 * - `with`: goes or loses its words with a row a pass reaches, by a cascade the database holds.
 * - `asks`: named back to them for them to say, never taken unasked.
 * - `expiry`: ends on its own within `within`, by a column the database has.
 * - `record`: a record of money that moved, kept for its time, which a forget leaves as it leaves
 *   the ledger.
 * - `own`: their own details or choices, which a forget of someone else leaves.
 * - `others`: someone else's words, or a group's or a circle's own rows, which follow that
 *   group's or circle's rules.
 * - `codes`: no words at all: codes, counts, hashes, ids, points, or the deployment's own.
 */
type ForgetReach =
  | {
      readonly by: "word";
      readonly store: string;
      readonly pass: string;
      readonly stretch: "time" | "words";
    }
  | {
      readonly by: "stretch";
      readonly store: string;
      readonly pass: string;
      readonly why: string;
    }
  | { readonly by: "with"; readonly parent: string }
  | { readonly by: "asks"; readonly why: string }
  | { readonly by: "expiry"; readonly column: string; readonly within: string }
  | { readonly by: "record"; readonly why: string }
  | { readonly by: "own"; readonly why: string }
  | { readonly by: "others"; readonly why: string }
  | { readonly by: "codes"; readonly why: string };

const word = (
  store: string,
  pass: string,
  stretch: "time" | "words" = "words"
): ForgetReach => ({ by: "word", store, pass, stretch });
const byStretch = (store: string, pass: string, why: string): ForgetReach => ({
  by: "stretch",
  store,
  pass,
  why,
});
const withRow = (parent: string): ForgetReach => ({ by: "with", parent });
const own = (why: string): ForgetReach => ({ by: "own", why });
const others = (why: string): ForgetReach => ({ by: "others", why });
const codes = (why: string): ForgetReach => ({ by: "codes", why });

const documentPass = "@core/memory/edits#forgetInDocument";
const wordsPass = "@db/services/forgetting#forgetWords";
const errandsPass = "@agent/lib/errands/forget#forgetInErrands";
const groupsPass = "@db/services/groups#forgetInGroupRows";
const investorPass = "@db/services/investors#forgetInInvestorDesk";
const moneyPass = "@db/services/money#forgetInMoneyDesk";
const circlesPass = "@db/services/circles#forgetInCircleRows";
const workPass = "@db/services/work#forgetInWorkDesk";
const teamsPass = "@db/services/teams#forgetTeamItemsOf";
const theDeployment = "about the deployment, nobody's words";
const theirAccount = "their own account and how they reach us";

const forgetAxis = new Map<string, ForgetReach>([
  // What is remembered, and the words a model reads again.
  ["memory_documents", word("memory", documentPass, "time")],
  // No words, and it cascades with its document (F97, RTP6).
  ["memory_health_marks", withRow("memory_documents")],
  // Derived from the document's words: a forget sweeps the wordings that went, an erasure cascades (WMS3).
  [
    "memory_vectors",
    word("search_copies", "@agent/lib/memory/search#forgetVectors", "time"),
  ],
  ["workstreams", word("memory", wordsPass)],
  ["user_profiles", word("memory", wordsPass)],
  ["conversation_messages", word("messages", wordsPass, "time")],
  [
    "made_files",
    word("made_files", "@db/services/forgetting#madeFilesThatMightSay", "time"),
  ],
  [
    "made_file_copies",
    codes(
      "which message and which file in their store carried a made thing, by its holder's id, and each send of it by our own key for it, never a word (FGT8, FGT13); a forget of the thing takes each back or bins it, and drops a send of it still held"
    ),
  ],
  // Work: a code workspace, recipes, errands, chains and jobs.
  // A stretch reaches it too: a code job run in it, or one from before the record still going when
  // a file of that chat went, takes the project whole (`forgetTheirFiles`, SF6, SF21).
  [
    "compute_projects",
    word(
      "workspaces",
      "@agent/lib/compute/snapshot#forgetWorkspacesAbout",
      "time"
    ),
  ],
  ["compute_snapshots", withRow("compute_projects")],
  [
    "compute_jobs",
    codes("which copy a code job started from and which it left, by id"),
  ],
  [
    "compute_job_files",
    codes(
      "which job's machine received which kept file, by its keyed folder and a time, never a name (SF19); a forget of the file takes its rows"
    ),
  ],
  [
    "code_recipe_run_files",
    codes(
      "which recipe run read which kept file, by its keyed folder and a time, never a name (SF27); a forget of the file takes its rows"
    ),
  ],
  [
    "compute_machines",
    codes("a machine's name and state, never what ran on it (HX43)"),
  ],
  [
    "code_recipes",
    word("recipes", "@db/services/code-recipes#forgetInRecipes"),
  ],
  ["code_recipe_runs", withRow("code_recipes")],
  // A stretch reaches the work worded in it too, made in it or a word written into it in it, by
  // `words_at` (`@agent/lib/errands/forget#forgetErrandsInAStretch`; the convergence cold check on
  // registry 7b, item 4): a job's and a chain's errand by time, and a standing thing's errand, as its
  // own rows are, only by its words (B4, PRG294).
  ["errands", word("errands", errandsPass, "time")],
  ["errand_steps", withRow("errands")],
  ["errand_events", codes("what happened to an errand, as codes")],
  ["errand_messages", codes("a channel's key for a message, and its role")],
  ["errand_grants", codes("a yes's bounds: a site, amounts and times")],
  ["result_sets", word("errands", errandsPass, "time")],
  // An offer's words copy theirs now (a reminder's copy of a note, SXS2-5; a plan's options,
  // SXSY2-10), so a stretch takes the offers made in it too, by time, as incognito's end does, and
  // any forget takes one that holds a line of what was remembered that went, word for word
  // (`forgetOffersOf`).
  ["offers", word("errands", errandsPass, "time")],
  ["chains", word("errands", errandsPass, "time")],
  ["chain_steps", word("errands", errandsPass, "time")],
  ["chain_journal", codes("a chain's codes, counts and amounts")],
  ["background_tasks", word("errands", errandsPass, "time")],
  ["task_evidence", word("errands", errandsPass, "time")],
  // What they carry in groups, and the desks.
  ["group_polls", word("groups", groupsPass)],
  ["group_splits", word("groups", groupsPass)],
  ["group_reminders", word("groups", groupsPass)],
  ["group_split_marks", withRow("group_splits")],
  ["deal_flow_decks", word("investor_desk", investorPass)],
  ["portfolio_chase_rows", word("investor_desk", investorPass)],
  ["portfolio_companies", word("investor_desk", investorPass)],
  ["investor_theses", word("investor_desk", investorPass)],
  ["deal_flow_runs", codes("a run's card, status and provider")],
  ["portfolio_chases", codes("a chase's card, month and provider")],
  ["money_items", word("money_desk", moneyPass)],
  ["invoices", word("money_desk", moneyPass)],
  // A stretch takes the cards made in it too, by time (FGT7, `forgetActionCardsSince`).
  [
    "action_cards",
    word(
      "action_cards",
      "@db/services/action-cards#forgetInActionCards",
      "time"
    ),
  ],
  ["trips", word("trips", "@agent/lib/trips/forget#forgetTripsAbout")],
  ["trip_expenses", withRow("trips")],
  ["monitors", word("monitors", "@db/services/monitors#forgetInMonitors")],
  [
    "automations",
    word("automations", "@db/services/automations#forgetInAutomations"),
  ],
  ["automation_runs", withRow("automations")],
  // ON-FORGET-STORES: the four stores no forget reached before. A stretch takes the filings that
  // came in it too, by time (FGT4, `forgetFiledSince`).
  [
    "filed_items",
    word("filed_items", "@db/services/agent-mail#forgetInFiledItems", "time"),
  ],
  ["care_reminders", word("care_reminders", circlesPass)],
  // What they sent another person here: "forget what I sent" and "forget everything" take the
  // receiver's copies back (PX10).
  [
    "circle_messages",
    word("people_sent", "@agent/lib/circles/forget#forgetAllSentBy", "time"),
  ],
  ["circle_asks", word("circle_asks", circlesPass)],
  ["work_drafts", word("work_desk", workPass)],
  ["work_cards", word("work_desk", workPass)],
  // Named back, for them to say.
  [
    "scheduled_agent_jobs",
    {
      by: "asks",
      why: "a reminder is something they asked for that still has to go out, so a forget names it back and it waits for them",
    },
  ],
  ["scheduled_agent_runs", withRow("scheduled_agent_jobs")],
  // Gone by their own time, within it.
  [
    "group_context",
    { by: "expiry", column: "expires_at", within: "72 hours at most" },
  ],
  ["pay_links", { by: "expiry", column: "expires_at", within: "a day" }],
  // Words they approved for our team, holding nothing a forget could find them by (FBK9, FBK18).
  ["chat_feedback", { by: "expiry", column: "expires_at", within: "180 days" }],
  // Partner offers lapse within two hours, a yes's ask in 30 minutes and a booking's home a day after
  // the trip; the hold sweep deletes lapsed rows, and "forget my bookings" deletes theirs (WTP1).
  [
    "travel_offers",
    {
      by: "expiry",
      column: "expires_at",
      within: "a day after the trip at most",
    },
  ],
  [
    "agent_mail_sent",
    {
      by: "expiry",
      column: "expires_at",
      within: "the market's message days (90 at launch)",
    },
  ],
  // A mail they wrote taken as a message: its subject, and the address its answer goes back to
  // until it has gone (EMC5), deleted a day on. A forget reaches it too (SXR9): a row goes with its
  // line, a stretch takes its own rows by time, and nothing a forget names stays in one.
  [
    "agent_mail_messages",
    word(
      "mail_messages",
      "@db/services/agent-mail#forgetInMailMessages",
      "time"
    ),
  ],
  // An address they changed away from: a handle, never a word of anyone's, deleted when it stops
  // receiving (AMH3).
  [
    "agent_mail_old_addresses",
    {
      by: "expiry",
      column: "receives_until",
      within: "30 days after the change",
    },
  ],
  [
    "browser_traces",
    {
      by: "expiry",
      column: "started_at",
      within: "the market's trace days (35 at launch)",
    },
  ],
  ["browser_trace_events", withRow("browser_traces")],
  ["browser_trace_domains", withRow("browser_traces")],
  [
    "browser_image_artifacts",
    {
      by: "expiry",
      column: "created_at",
      within: "the market's trace days (35 at launch)",
    },
  ],
  [
    "chats",
    {
      by: "expiry",
      column: "updated_at",
      within: "the market's trace days (35 at launch)",
    },
  ],
  [
    "outage_notices",
    {
      by: "expiry",
      column: "created_at",
      within: "the line they are owed, and a day after it",
    },
  ],
  // Money that moved, kept for its time.
  [
    "purchases",
    {
      by: "record",
      why: "a purchase or booking bound to their yes, kept with their account as its record",
    },
  ],
  // A booking or a payment bound to their yes, kept as its record, as a purchase is; a disconnect
  // or "forget my bookings" or "forget my payments" takes them through the desk's own forget.
  [
    "booking_records",
    {
      by: "record",
      why: "a table, flight or stay booked on their yes, kept with their account as its record",
    },
  ],
  ["booking_attempts", withRow("booking_records")],
  [
    "travel_bookings",
    {
      by: "record",
      why: "a partner's travel order made on their yes, kept with their account as its record",
    },
  ],
  [
    "pay_mandates",
    {
      by: "record",
      why: "what they allowed to be paid, kept as the record each payment under it answers to",
    },
  ],
  [
    "pay_ledger",
    {
      by: "record",
      why: "a payment or refund under their mandate, kept with their account as its record",
    },
  ],
  [
    "pay_records",
    {
      by: "record",
      why: "the signed record of a mandate or payment, kept for audit as its record",
    },
  ],
  // Field round 2 (B5, B9, C2, C3).
  [
    "file_destinations",
    own(
      "where their files go: a store, its folder id and two instants, no words"
    ),
  ],
  [
    "teams",
    others("a team's own name and folder, shared by its members (TMK9)"),
  ],
  [
    "team_members",
    own("their own yes to a team, which leaving ends at once (TMK9)"),
  ],
  [
    "team_invites",
    { by: "expiry", column: "expires_at", within: "72 hours at most" },
  ],
  // A kit they set, by its template's name, voice or forbidden words, or set in the stretch; it
  // goes with its only admin too (TMK9). Counted with their team items (F2Y7b, RTP1).
  ["brand_kits", word("team_items", teamsPass, "time")],
  ["team_items", word("team_items", teamsPass, "time")],
  [
    "appointment_records",
    {
      by: "record",
      why: "an appointment booked on their yes, kept as its record; never a date of birth, insurance or a visit's reason",
    },
  ],
  [
    "followed_orders",
    word("followed_orders", "@db/services/after-sale#forgetInFollowedOrders"),
  ],
  // Their own.
  ["user", own(theirAccount)],
  ["account", own(theirAccount)],
  ["session", own(theirAccount)],
  ["verification", own(theirAccount)],
  ["channel_identities", own(theirAccount)],
  [
    "channel_profiles",
    own(
      "the name they go by, their language and the kind of device they signed up on"
    ),
  ],
  ["portal_sessions", own("their own sign-up: the name and zone they gave")],
  ["settings", own("their own settings")],
  ["spend_limits", own("the limits they set")],
  ["care_settings", own("their simple mode")],
  ["presence_settings", own("their location choices")],
  ["recap_choices", own("whether they want the Sunday recap")],
  [
    "work_style_notes",
    own("patterns of how they write, gone on 'forget how I write'"),
  ],
  ["money_desks", own("their desk's settings and their own seller details")],
  ["pay_details", own("their own sealed pay details")],
  ["vault_items", own("their own saved logins and details, sealed")],
  ["encrypted_secrets", own("their own sealed secrets")],
  ["connector_accounts", own("their own connection, sealed")],
  ["connector_attempts", own("a try at connecting, hashed and sealed")],
  ["connector_consents", own("when they agreed at a provider")],
  [
    "mail_push_watches",
    own(
      "a watch on their mailbox: a keyed hash of its address and Gmail's change counter"
    ),
  ],
  ["link_confirmations", own("a link of theirs, hashed and sealed")],
  ["app_connections", own("their own connection to another app, sealed")],
  ["app_connect_attempts", own("a link of theirs to connect an app, hashed")],
  ["agent_mail_addresses", own("their own agent address")],
  ["board_states", own("their board choice")],
  [
    "send_holds",
    codes("a send of theirs waiting out its 20 s, by kind and state"),
  ],
  ["app_menu_buttons", own("their chat's menu button")],
  ["waitlist_entries", own("their own number, sealed")],
  ["status_subscribers", own("a sealed address that asked for status mail")],
  [
    "waitlist_leads",
    own("their own name and email on the landing site's waitlist, sealed"),
  ],
  [
    "waitlist_blocked_leads",
    own(
      "a founder's block on their own email, by its keyed hash alone, kept after they left (WLA17)"
    ),
  ],
  // Incognito and what they chose to keep less of (BG2-R, RR13 and RR14): ids, times and a choice.
  [
    "incognito_windows",
    own("when they went incognito, and when they ended it"),
  ],
  [
    "incognito_holds",
    own("when a window a legal hold kept began and ended, until its words go"),
  ],
  ["privacy_choices", own("what they chose to keep less of")],
  ["account_pauses", own("their account paused from a chat of theirs")],
  // Someone else's, or a group's or a circle's.
  ["group_chats", others("the group's own name, as the channel gives it")],
  [
    "circle_invites",
    others("an invite and what each will be called: the circle's rules"),
  ],
  [
    "circle_links",
    others("the pair and what each calls the other: the circle's rules"),
  ],
  [
    "circle_pending",
    others("a line to the other person, held by their own gate"),
  ],
  [
    "circle_eta_watches",
    others("a place name told to someone else, while the share runs"),
  ],
  ["on_behalf_chats", others("the other party's name as the channel gives it")],
  ["invite_names", others("an inviter's first name, with its invite")],
  // No words.
  ["agent_mail_senders", codes("keyed hashes of their own addresses")],
  [
    "agent_mail_retired_addresses",
    codes("keyed hashes of addresses once given, with nobody on them"),
  ],
  ["agent_sessions", codes("a session's ids")],
  ["browser_sessions", codes("a session's ids")],
  ["browser_recipes", codes("which flow on which site, by codes (REC5)")],
  ["live_handoffs", codes("a handoff's hashes, ids and state")],
  ["living_messages", codes("a card's message id, hashes and stage")],
  ["live_locations", codes("a share's newest point")],
  ["presence_points", codes("a point while a share runs")],
  ["presence_history", codes("a kept point and its kind")],
  [
    "urgent_climbs",
    codes("a message key and its state; the words are the message's"),
  ],
  ["circle_scopes", codes("a scope and each one's yes")],
  ["circle_lines", codes("which line about someone went where, by key")],
  // People messaging (PX): a name, a day's tries, requests, blocks, groups and their members.
  [
    "at_names",
    own("the name they're found by, held with no user after erasure"),
  ],
  ["at_name_tries", codes("how many names they tried today")],
  [
    "circle_requests",
    others("a request and the name the sender typed: theirs and the other's"),
  ],
  ["circle_blocks", codes("a block, mute or Not now, by kind")],
  ["circle_lists", own("a group's name, as its owner named it")],
  ["circle_list_members", codes("who is in a group, by state")],
  ["compliance_cases", codes("a closed code with a clock")],
  ["conversations", codes("a thread's channel and ids")],
  ["conversation_turns", codes("a turn's times and closed-set tags")],
  ["turn_tool_counts", codes("a turn's tool counts")],
  ["message_sources", codes("what a turn read, as a keyed hash")],
  ["delivered_messages", codes("what was delivered, by id")],
  ["cost_ledger", codes("billed tries, as codes and numbers")],
  ["cost_spend_windows", codes("a ceiling's window, by ref")],
  ["usage_accounts", codes("their usage, as codes and totals")],
  ["usage_days", codes("their usage by day, as counts")],
  ["control_plane_decisions", codes("identifiers and machine codes only")],
  ["telemetry_spans", codes("closed names and allow-listed attributes")],
  ["beta_invites", codes("an invite's code hash")],
  ["workspaces", codes("a workspace's id")],
  ["workspace_memberships", codes("who owns a workspace")],
  ["app_links", codes("a one-time link, by hash")],
  ["app_sessions", codes("an open app, by hash")],
  ["app_deletions", codes("a deletion's steps and counts")],
  ["app_asks", codes("an approval's ids")],
  ["export_links", codes("a link, by hash")],
  ["web_grants", codes("a grant, by hash")],
  ["break_glass_grants", codes("an operator's grant, by reason code")],
  ["third_party_contacts", codes("a recipient, by hash")],
  ["channel_pairings", codes("a pairing's codes and hashes")],
  ["channel_declines", codes("a hash and a country")],
  ["channel_onboarding", codes("a hash, a stage and our own wording")],
  ["channel_business_connections", codes("a connection's ids")],
  ["channel_door_events", codes("a provider's event id")],
  ["channel_pairing_misses", codes("a keyed hash and a count")],
  ["request_windows", codes("a keyed hash, for an hour")],
  ["feedback_marks", codes("a keyed hash and a count, for two days")],
  ["consent_records", codes("a keyed hash, a code and a time")],
  ["rights_requests", codes("the request log")],
  ["erasure_receipts", codes("a receipt that names nobody")],
  ["statutory_holds", codes("sealed under a floor, with no product access")],
  ["eq_day_counts", codes("counts per day, market and closed code")],
  ["kpi_followups_daily", codes("counts per market and day")],
  ["cohort_retention", codes("aggregates per cohort")],
  ["turn_cost_daily", codes("aggregates by turn kind")],
  ["kpi_daily", codes("aggregates per market and day")],
  ["audit_events", codes("the ledger: no words")],
  ["audit_event_details", codes("encrypted under the subject's own key")],
  ["audit_subjects", codes("the link to a person")],
  ["audit_subject_keys", codes("a key")],
  ["audit_chain_heads", codes(theDeployment)],
  ["audit_checkpoints", codes(theDeployment)],
  ["audit_checkpoint_anchors", codes(theDeployment)],
  ["audit_checkpoint_heads", codes(theDeployment)],
  ["audit_legal_holds", codes("counsel's hold, by reason code")],
  ["telemetry_points", codes("labels from a closed list")],
  ["telemetry_rollups", codes("aggregates")],
  ["telemetry_rollups_minute", codes("aggregates")],
  ["telemetry_rollups_day", codes("aggregates")],
  ["span_rollups_minute", codes("aggregates")],
  ["span_rollups_hour", codes("aggregates")],
  ["span_split_accounts_hour", codes("counts")],
  ["span_rollups_day", codes("aggregates")],
  ["slo_counts_minute", codes("counts")],
  ["slo_counts_hour", codes("counts")],
  ["slo_counts_day", codes("counts")],
  ["load_15m", codes("load per market")],
  ["load_daily", codes("load per market")],
  ["rollup_watermarks", codes(theDeployment)],
  ["service_instances", codes(theDeployment)],
  ["schedule_runs", codes(theDeployment)],
  ["outages", codes(theDeployment)],
  ["ops_alert_states", codes(theDeployment)],
  ["ops_alert_events", codes(theDeployment)],
  ["ops_alert_acks", codes(theDeployment)],
  ["ops_alert_runs", codes(theDeployment)],
  ["compute_reaper_leases", codes(theDeployment)],
  ["status_checks", codes(theDeployment)],
  ["status_days", codes(theDeployment)],
  ["status_incidents", codes(theDeployment)],
  ["status_incident_updates", codes(theDeployment)],
  ["status_notices", codes("which update went to which subscriber")],
  ["compliance_signoffs", codes(theDeployment)],
  [
    "waitlist_blocked_domains",
    codes("an email domain a founder blocked, never an address"),
  ],
  ["compliance_incidents", codes(theDeployment)],
  ["control_plane_overrides", codes(theDeployment)],
  ["control_plane_override_audit", codes(theDeployment)],
  ["prompt_versions", codes(theDeployment)],
  ["prompt_approvals", codes(theDeployment)],
  ["prompt_active", codes(theDeployment)],
  ["prompt_audit", codes(theDeployment)],
  ["prompt_sets", codes(theDeployment)],
  // The keyed digest of each paragraph the door handed a session, never a word: gone with the
  // conversation, 40 days after its last use, and with a stretch's forget, which takes each one
  // seen in that stretch (PRG246, PRG266).
  [
    "session_words",
    byStretch(
      "session_ledger",
      "@db/services/session-words#forgetSessionWordsSince",
      "a keyed digest names no word, so only a stretch of time finds one"
    ),
  ],
  ["crisis_referral_counts", codes("counts by state")],
  ["crisis_count_reviews", codes("the same counts, reviewed")],
  ["cost_daily", codes("aggregates")],
  ["cost_monthly", codes("aggregates")],
  ["fixed_costs", codes(theDeployment)],
  ["vendor_invoices", codes(theDeployment)],
  ["vendor_items", codes("a vendor's id, kind and place, and times")],
]);

const client = new PGlite();
const database = drizzle(client);

function tablesInSchema() {
  return Object.values(schema)
    .filter((value) => is(value, PgTable))
    .map((table) => getTableName(table));
}

/** Who deletes along with whom, as the database will do it. */
async function cascadeEdges() {
  const { rows } = await client.query(`
    SELECT child.relname AS child, parent.relname AS parent
    FROM pg_constraint c
    JOIN pg_class child ON child.oid = c.conrelid
    JOIN pg_class parent ON parent.oid = c.confrelid
    WHERE c.contype = 'f' AND c.confdeltype = 'c'
  `);
  return z
    .array(z.object({ child: z.string(), parent: z.string() }))
    .parse(rows);
}

beforeAll(async () => {
  // The migrations, then whatever the schema files hold beyond them, so a wave's new tables are
  // checked before its one migration is generated (WX1).
  await applyTreeSchema(client, database);
}, 120_000);

afterAll(async () => {
  await client.close();
});

describe("every table a deletion might have to know about", () => {
  it("has been classified, so a new one fails here until someone says what happens to it", () => {
    const classified = new Set([
      ...takenDirectly,
      ...goesWithThem,
      ...staysOnPurpose.keys(),
    ]);
    const missing = tablesInSchema().filter(
      (table: string) => !classified.has(table)
    );
    expect(missing).toEqual([]);
  });

  it("has been classified once, and only tables that exist have been", () => {
    const tables = new Set<string>(tablesInSchema());
    const all = [...takenDirectly, ...goesWithThem, ...staysOnPurpose.keys()];
    expect(all.filter((table) => !tables.has(table))).toEqual([]);
    expect(new Set(all).size).toBe(all.length);
  });

  it("says it goes with them only where a chain of cascades really reaches them", async () => {
    const edges = await cascadeEdges();
    const reaches = (table: string, seen = new Set<string>()): boolean => {
      if (table === "user" || table === "workspaces") return true;
      if (seen.has(table)) return false;
      seen.add(table);
      return edges
        .filter(({ child }) => child === table)
        .some(({ parent }) => reaches(parent, seen));
    };
    const broken = [...goesWithThem].filter((table) => !reaches(table));
    expect(broken).toEqual([]);
  });

  it("gives its reason wherever something stays", () => {
    expect(
      [...staysOnPurpose].filter(([, reason]) => reason.length < 5)
    ).toEqual([]);
  });
});

/** Why a forget leaves a row as it is, where it does: a pass or a cascade needs no reason. */
function whyOf(reach: ForgetReach) {
  switch (reach.by) {
    case "word":
    case "with":
      return undefined;
    case "expiry":
      return reach.within;
    default:
      return reach.why;
  }
}

/** A module's file, from the alias a pass is named by. */
function fileOf(specifier: string) {
  const path = specifier.replace(/^@(core|db|agent)\//u, "$1/");
  return [`${path}.ts`, `${path}/index.ts`].find((file) => existsSync(file));
}

/** The stores `forgetAStretch` counts, read from its own body in the fan-out. */
function storesAStretchReaches(fanOut: string) {
  const start = fanOut.indexOf("async function forgetAStretch(");
  const body = fanOut.slice(start, fanOut.indexOf("\n}\n", start));
  return new Set(
    [...body.matchAll(/reached\.add\(\s*"([a-z_]+)"/gu)].flatMap(([, store]) =>
      store === undefined ? [] : [store]
    )
  );
}

describe("how a forget reaches every table (ON-FORGET-STORES, B4)", () => {
  it("has been said, for every table, once, so a new one fails here until someone says", () => {
    const tables = tablesInSchema();
    expect(tables.filter((table) => !forgetAxis.has(table))).toEqual([]);
    const known = new Set<string>(tables);
    expect([...forgetAxis.keys()].filter((table) => !known.has(table))).toEqual(
      []
    );
  });

  it("names, for every table a forget reaches by word, a counted store and a pass the fan-out runs", () => {
    const fanOut = readFileSync("agent/lib/memory/forget.ts", "utf8");
    const stores = counterLabelList("forget.rows", "kind") ?? [];
    const broken = [...forgetAxis].flatMap(([table, reach]) => {
      if (reach.by !== "word" && reach.by !== "stretch") return [];
      const [specifier = "", name = ""] = reach.pass.split("#");
      const file = fileOf(specifier);
      const exported =
        file !== undefined &&
        new RegExp(`export (?:async )?function ${name}\\b`, "u").test(
          readFileSync(file, "utf8")
        );
      const called = new RegExp(`\\b${name}\\b`, "u").test(fanOut);
      return exported && called && stores.includes(reach.store) ? [] : [table];
    });
    expect(broken).toEqual([]);
  });

  it("says a row goes with another only where a cascade really takes it", async () => {
    const edges = await cascadeEdges();
    const broken = [...forgetAxis].flatMap(([table, reach]) =>
      reach.by === "with" &&
      !edges.some(
        ({ child, parent }) => child === table && parent === reach.parent
      )
        ? [table]
        : []
    );
    expect(broken).toEqual([]);
  });

  it("says a row ends on its own only where the database has the column it ends by", async () => {
    const { rows } = await client.query(
      "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'"
    );
    const columns = new Set(
      z
        .array(z.object({ table_name: z.string(), column_name: z.string() }))
        .parse(rows)
        .map((row) => `${row.table_name}.${row.column_name}`)
    );
    const broken = [...forgetAxis].flatMap(([table, reach]) =>
      reach.by === "expiry" && !columns.has(`${table}.${reach.column}`)
        ? [table]
        : []
    );
    expect(broken).toEqual([]);
  });

  it("says, for every store, how a stretch of time reaches it, as the stretch's own pass counts", () => {
    const reached = storesAStretchReaches(
      readFileSync("agent/lib/memory/forget.ts", "utf8")
    );
    const byTime = new Set(
      [...forgetAxis.values()].flatMap((reach) =>
        (reach.by === "word" && reach.stretch === "time") ||
        reach.by === "stretch"
          ? [reach.store]
          : []
      )
    );
    // A moment is a line of the memory document, so its count goes with memory's.
    expect(
      [...reached].filter((store) => store !== "moments").toSorted()
    ).toEqual([...byTime].toSorted());
  });

  it("gives its reason wherever a forget does not take a row by its words", () => {
    expect(
      [...forgetAxis].filter(([, reach]) => {
        const why = whyOf(reach);
        return why !== undefined && why.length < 5;
      })
    ).toEqual([]);
  });
});

describe("what a forget says a vendor still keeps (the sound round, SNA5)", () => {
  // Its first line loads the whole forget module cold, which alone passed 5 s on a loaded machine
  // (17 s measured in the fix stage): a budget of its own. Nothing it checks is looser.
  it(
    "a stretch that went with a made sound track adds the vendor sentence, and one with none does not",
    { timeout: 60_000 },
    async () => {
      const { keptAtVendorNote } = await import("@agent/lib/memory/forget");
      const sentence = "stays with our audio vendor until we clear it by hand";
      // The names the audio tool gives what it made (`core/media/made-sound.ts`).
      expect(keptAtVendorNote(["notes.pdf", "sound-effect.mp3"])).toContain(
        sentence
      );
      expect(keptAtVendorNote(["music.mp3"])).toContain(sentence);
      expect(keptAtVendorNote(["notes.pdf", "narration.mp3"])).toBe("");
      // The verifier (SNY4): a made video with sound and a narration with a bed hold sound the vendor
      // keeps too; the same things without sound do not.
      expect(keptAtVendorNote(["video-with-sound.mp4"])).toContain(sentence);
      expect(keptAtVendorNote(["narration-with-music.mp3"])).toContain(
        sentence
      );
      expect(keptAtVendorNote(["video.mp4"])).toBe("");
      expect(keptAtVendorNote([])).toBe("");
      // Both receipts, a stretch's and a thing's, carry it from what ended.
      const fanOut = readFileSync("agent/lib/memory/forget.ts", "utf8");
      const stretch = fanOut.slice(
        fanOut.indexOf("async function forgetAStretch("),
        fanOut.indexOf(
          "\n}\n",
          fanOut.indexOf("async function forgetAStretch(")
        )
      );
      expect(stretch).toMatch(/keptAtVendorNote\(madeInIt\?\.endedNames/u);
      expect(fanOut).toMatch(/keptAtVendorNote\(endedNames\)/u);
      const named = readFileSync("core/media/made-sound.ts", "utf8");
      expect(named).toContain('fileName: "sound-effect.mp3"');
      expect(named).toContain('fileName: "music.mp3"');
    }
  );
});
