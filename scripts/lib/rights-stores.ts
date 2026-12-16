/**
 * The stores waves 6 to 8 added that a deletion has to reach (rule 8, master plan 10.8; wave 7
 * leftover 23), planted for one person as each one's own code writes them, with a word in every
 * one that can hold words: a chain with its steps, its grant and its journal (8A); an automation
 * and a run (8B); a card of next steps (8C); a group of theirs with a poll, a reminder, a split, a
 * claim and their sealed pay details (8D); a pairing, an urgent climb and their presence (8F); a
 * thesis, a portfolio, a deal flow run's deck and a chase's row (8G); a live share, a living
 * message and the line owed after an outage (6B, 6F); the work desk's drafts and style note,
 * on a lapsed Google row that holds no grant anyone can open (7G; wave 8 leftover 7); a trip
 * (9C); the money desk (9B); a circle invite they made, a reminder they set themselves, a line
 * held for quiet hours and a line about them (9A); a one-time link and a session of the
 * Mini App (9D); and a mail they wrote to their agent, its answer not gone yet (EMC11, SXR9).
 *
 * Every row is settled, paused or far off, so no sweep acts on it while a scenario runs.
 * `scripts/e2e-rights.ts` plants these before a deletion and scans every table after it, and
 * `tests/rights/planted-stores.test.ts` runs the same statements on the real migrations, so the
 * harness never rots on a column that changed.
 */
import { randomUUID } from "node:crypto";

export interface PlantFor {
  readonly conversationId: string;
  readonly userId: string;
  readonly market: string;
  /** Lower-case letters and digits only, so it goes into SQL as it is. */
  readonly word: string;
}

/** Tables that hold the word once these are planted, for a scan to find before and after. */
export const plantedWithWords = [
  "public.chains",
  "public.chain_steps",
  "public.errand_grants",
  "public.automations",
  "public.automation_runs",
  "public.action_cards",
  "public.group_chats",
  "public.group_polls",
  "public.group_reminders",
  "public.group_splits",
  "public.group_split_marks",
  "public.pay_details",
  "public.investor_theses",
  "public.portfolio_companies",
  "public.deal_flow_decks",
  "public.portfolio_chase_rows",
  "public.presence_points",
  "public.live_locations",
  "public.living_messages",
  "public.outage_notices",
  "public.trips",
  "public.trip_expenses",
  "public.money_desks",
  "public.money_items",
  "public.invoices",
  "public.work_drafts",
  "public.work_style_notes",
  "public.circle_invites",
  "public.care_reminders",
  "public.circle_pending",
  "public.made_files",
  "public.agent_mail_messages",
] as const;

/** Rows that hold no words of theirs, counted by the person or the conversation instead. */
export function plantedWithoutWords(input: PlantFor) {
  const { conversationId, userId } = input;
  return {
    chain_journal: `select count(*) from chain_journal where conversation_id = '${conversationId}'`,
    recap_choices: `select count(*) from recap_choices where conversation_id = '${conversationId}'`,
    channel_pairings: `select count(*) from channel_pairings where home_user_id = '${userId}'`,
    urgent_climbs: `select count(*) from urgent_climbs where user_id = '${userId}'`,
    presence_history: `select count(*) from presence_history where user_id = '${userId}'`,
    presence_settings: `select count(*) from presence_settings where user_id = '${userId}'`,
    deal_flow_runs: `select count(*) from deal_flow_runs where user_id = '${userId}'`,
    portfolio_chases: `select count(*) from portfolio_chases where user_id = '${userId}'`,
    connector_accounts: `select count(*) from connector_accounts where user_id = '${userId}'`,
    care_settings: `select count(*) from care_settings where user_id = '${userId}'`,
    circle_lines: `select count(*) from circle_lines where subject_user_id = '${userId}'`,
    circle_messages: `select count(*) from circle_messages where sender_user_id = '${userId}'`,
    app_links: `select count(*) from app_links where user_id = '${userId}'`,
    app_sessions: `select count(*) from app_sessions where user_id = '${userId}'`,
  } as const;
}

/** A code's, a link's or a session's hash as each is kept: unique to a plant, never a code. */
const hashed = () => randomUUID().replaceAll("-", "");

/** The statements, in order, each one on its own. */
export function plantStores(input: PlantFor): readonly string[] {
  const { conversationId: c, userId: u, market: m, word: w } = input;
  if (!/^[a-z0-9]+$/u.test(w)) throw new Error("A plain word, please.");
  const errand = randomUUID();
  const chain = randomUUID();
  const automation = randomUUID();
  const group = randomUUID();
  const split = randomUUID();
  const run = randomUUID();
  const chase = randomUUID();
  const outage = randomUUID();
  const trip = randomUUID();
  // A group id as Telegram writes one, unique to this plant.
  const room = `-100${String(Date.now())}${String(Math.floor(Math.random() * 1000))}`;
  return [
    // 8A: a chain, planned and asleep, with what a leg found and carried, and its grant.
    `insert into errands (id, conversation_id, user_id, market, channel, subject_hash, handle, kind, source_id, label) values ('${errand}', '${c}', '${u}', '${m}', 'telegram', 'e2e', 901, 'chain', '${chain}', 'Fares to ${w}chain')`,
    `insert into chains (id, errand_id, conversation_id, user_id, market, channel, subject_hash, plan, request, status, budget_micros, estimate_micros, ends_at) values ('${chain}', '${errand}', '${c}', '${u}', '${m}', 'telegram', 'e2e', '{"label":"Fares to ${w}plan","steps":[{"kind":"tell","label":"Say the ${w}step fare"}]}'::jsonb, 'tell me when the ${w}request fare drops', 'paused', 500000, 100000, now() + interval '7 days')`,
    `insert into chain_steps (chain_id, place, kind, status, findings, carry) values ('${chain}', 1, 'tell', 'done', '{"items":[{"key":"${w}item","title":"${w}finding fare"}]}'::jsonb, 'read so far: ${w}carry')`,
    `insert into errand_grants (chain_id, conversation_id, user_id, place, bounds, uses_left, expires_at, revoked_at) values ('${chain}', '${c}', '${u}', 1, '{"action":"checkout","site":"${w}site.example"}'::jsonb, 0, now() + interval '1 day', now())`,
    `insert into chain_journal (chain_id, conversation_id, code, count) values ('${chain}', '${c}', 'planned', 1)`,
    // 8B: an automation, paused, and a run's line.
    `insert into automations (id, conversation_id, user_id, market, channel, subject_hash, kind, label, spec, status, expires_at) values ('${automation}', '${c}', '${u}', '${m}', 'telegram', 'e2e', 'standing', 'Tell me when ${w}automation is cheap', '{"label":"${w}spec"}'::jsonb, 'paused', now() + interval '30 days')`,
    `insert into automation_runs (automation_id, conversation_id, n, trigger, outcome, line) values ('${automation}', '${c}', 1, 'manual', 'told', 'The ${w}run fare is 200')`,
    `insert into recap_choices (conversation_id, off) values ('${c}', true)`,
    // 8C: a card of next steps, settled.
    `insert into action_cards (conversation_id, user_id, market, channel, subject_hash, tag, source, kind, card, state, expires_at) values ('${c}', '${u}', '${m}', 'telegram', 'e2e', '${w}tag', 'forward', 'bill', '{"heading":"Rent to ${w}landlord","rows":[]}'::jsonb, 'settled', now() + interval '1 day')`,
    // 8D: a group of theirs, with what they carry there, none of it due for a month.
    `insert into group_chats (id, channel, provider_conversation_id, owner_user_id, owner_subject_hash, market, title, owner_name) values ('${group}', 'telegram', '${room}', '${u}', 'e2e', '${m}', '${w}group trip', '${w}owner')`,
    `insert into group_polls (group_id, owner_user_id, kind, question, topic, options, closes_at, expires_at) values ('${group}', '${u}', 'room', 'Where for ${w}poll dinner?', '${w}topic', '["${w}option","Elsewhere"]'::jsonb, now() + interval '30 days', now() + interval '31 days')`,
    `insert into group_reminders (group_id, owner_user_id, words, due_at) values ('${group}', '${u}', 'Pay the ${w}reminder deposit', now() + interval '30 days')`,
    `insert into group_splits (id, group_id, owner_user_id, label, currency, total_minor, shares, state, expires_at) values ('${split}', '${group}', '${u}', '${w}split dinner', 'INR', 300000, '[{"name":"${w}member","minor":150000}]'::jsonb, 'settled', now() + interval '7 days')`,
    `insert into group_split_marks (split_id, share, claimed_by) values ('${split}', 1, '${w}claimer')`,
    `insert into pay_details (user_id, kind, sealed, shown) values ('${u}', 'upi', 'sealed${w}', '${w}***@upi')`,
    // 8F: a pairing that ran out, an urgent message that settled, and their presence.
    `insert into channel_pairings (home_user_id, home_channel, home_external_id, home_conversation_id, market, for_channel, code_hash, state, expires_at) values ('${u}', 'telegram', 'e2e', '${c}', '${m}', 'imessage', 'e2e', 'expired', now() - interval '1 hour')`,
    `insert into urgent_climbs (user_id, conversation_id, message_key, channel, market, kind, sent_at, state) values ('${u}', '${c}', 'e2e', 'telegram', '${m}', 'reminder', now() - interval '1 hour', 'settled')`,
    `insert into presence_points (user_id, conversation_id, provider_message_id, latitude, longitude, at, until) values ('${u}', '${c}', '${w}share', 12.9716, 77.5946, now(), now() + interval '1 hour')`,
    `insert into presence_history (user_id, kind, latitude, longitude, at, expires_at) values ('${u}', 'parked', 12.9716, 77.5946, now(), now() + interval '1 day')`,
    `insert into presence_settings (user_id, history) values ('${u}', true)`,
    // 8G: a thesis and a portfolio they told us, a deal flow run's deck, a chase's row.
    `insert into investor_theses (user_id, subject_hash, words, criteria) values ('${u}', 'e2e', 'Seed rounds in ${w}thesis climate', '{}'::jsonb)`,
    `insert into portfolio_companies (user_id, domain, name, contact) values ('${u}', '${w}co.example', '${w}company', '${w}founder@${w}co.example')`,
    `insert into deal_flow_runs (id, tag, user_id, conversation_id, market, subject_hash, provider, status, since, ended_at, expires_at) values ('${run}', '${w}deals', '${u}', '${c}', '${m}', 'e2e', 'google', 'done', now() - interval '1 day', now(), now() + interval '14 days')`,
    `insert into deal_flow_decks (run_id, message_id, thread_id, file_name, sender, subject, received_at, state, read_at) values ('${run}', '${w}message', '${w}thread', '${w}deck.pdf', '${w}sender', 'Raising for ${w}startup', now(), 'read', now())`,
    `insert into portfolio_chases (id, tag, user_id, conversation_id, market, subject_hash, provider, month, since, looked_at, expires_at) values ('${chase}', '${w}chase', '${u}', '${c}', '${m}', 'e2e', 'google', '2026-10', now() - interval '10 days', now(), now() + interval '45 days')`,
    `insert into portfolio_chase_rows (chase_id, place, company, domain, contact, subject) values ('${chase}', 1, '${w}company', '${w}co.example', '${w}founder', 'October update from ${w}company')`,
    // 6B and 6F: a live share's newest point, a living message gone from the chat, and the line
    // owed after an outage that was dropped.
    `insert into live_locations (conversation_id, provider_message_id, latitude, longitude, live_until) values ('${c}', '${w}live', 12.9716, 77.5946, now() + interval '1 hour')`,
    `insert into living_messages (conversation_id, channel, kind, subject_id, status) values ('${c}', 'telegram', 'checklist', '${w}living', 'gone')`,
    `insert into outages (id, started_at, ended_at, detected_by, recovered_at) values ('${outage}', now() - interval '2 hours', now() - interval '1 hour', 'heartbeat', now() - interval '1 hour')`,
    `insert into outage_notices (outage_id, conversation_id, missed, status) values ('${outage}', '${c}', '[{"say":"Call the ${w}outage plumber"}]'::jsonb, 'dropped')`,
    // 9C: a trip, paused and far off, with a receipt's facts.
    `insert into trips (id, conversation_id, user_id, market, channel, subject_hash, status, source, source_key, title, legs, zone, starts_at, ends_at) values ('${trip}', '${c}', '${u}', '${m}', 'telegram', 'e2e', 'paused', 'forward', 'e2e-${w}', 'Trip to ${w}city', '[{"carrier":"QF","number":"1","from":"SYD","to":"MEL","departs":"2027-01-10T09:15"}]'::jsonb, 'UTC', now() + interval '60 days', now() + interval '61 days')`,
    `insert into trip_expenses (trip_id, conversation_id, merchant, amount_minor, currency, day) values ('${trip}', '${c}', '${w}cafe', 1250, 'AUD', '2027-01-10')`,
    // 9B: their money desk, off, with the details their invoices carry; a bill kept from a forward,
    // paid; and an invoice they made, paid, so no chaser or card goes while a scenario runs.
    `insert into money_desks (user_id, conversation_id, market, subject_hash, "on", seller) values ('${u}', '${c}', '${m}', 'e2e', false, '{"name":"${w}studio","upi":"${w}@okhdfc"}'::jsonb) on conflict (user_id) do nothing`,
    `insert into money_items (user_id, conversation_id, market, subject_hash, kind, status, title, amount_minor, currency, day, source, dedupe_key, expires_at) values ('${u}', '${c}', '${m}', 'e2e', 'bill', 'paid', 'Rent to ${w}landlord', 3200000, 'INR', '2026-12-05', '{"kind":"forward","text":"Rent to ${w}landlord due on the 5th"}'::jsonb, '${w}-bill', now() + interval '30 days')`,
    `insert into invoices (user_id, conversation_id, market, subject_hash, number, status, currency, client, seller, lines, taxes, subtotal_minor, tax_minor, total_minor, issued_on, due_on, paid_on, expires_at) values ('${u}', '${c}', '${m}', 'e2e', 'INV-${w}', 'paid', 'INR', '{"name":"${w}client"}'::jsonb, '{"name":"${w}studio"}'::jsonb, '[{"description":"${w}branding","quantity":1,"unitMinor":100,"amountMinor":100}]'::jsonb, '[]'::jsonb, 100, 0, 100, '2026-11-01', '2026-11-16', '2026-11-10', now() + interval '400 days')`,
    // 7G: the work desk's draft and their style note hang off a Google row. This one has lapsed,
    // allows nothing and holds no grant anyone can open, so no sweep reads with it, and the
    // erasure's disconnect finds no token to take back at Google.
    `insert into connector_accounts (user_id, provider, subject_hash, market, abilities, sealed_key, sealed_access, access_expires_at, status) values ('${u}', 'google', 'e2e', '${m}', '{}', 'e2e-sealed', 'e2e-sealed', now() - interval '1 day', 'lapsed') on conflict do nothing`,
    `insert into work_drafts (user_id, provider, conversation_id, "to", cc, subject, body, expires_at) values ('${u}', 'google', '${c}', array['${w}client@example.com'], array[]::text[], 'Re: the ${w}proposal', 'Thanks, the ${w}draft is attached.', now() + interval '7 days')`,
    `insert into work_style_notes (user_id, provider, learning, note, learnt_from) values ('${u}', 'google', 'on', '{"lines":["Signs off as ${w}name"]}'::jsonb, 3) on conflict do nothing`,
    // 9A: an invite of theirs that ran out, a reminder they set themselves with nobody told, a
    // line held for quiet hours a month off, their simple mode, and a line about them.
    `insert into circle_invites (code_hash, inviter_user_id, inviter_conversation_id, market, called, inviter_name, relation, asks, kept, state, expires_at) values ('${hashed()}', '${u}', '${c}', '${m}', '${w}mum', '${w}son', 'family', '[]'::jsonb, '[]'::jsonb, 'expired', now() - interval '1 day')`,
    `insert into care_reminders (user_id, set_by_user_id, words, at, zone, status, next_due_at) values ('${u}', '${u}', 'Take the ${w}tablet', '09:00', 'UTC', 'stopped', now() + interval '30 days')`,
    `insert into care_settings (user_id, simple_mode) values ('${u}', false) on conflict do nothing`,
    `insert into circle_pending (key, user_id, text, due_at) values ('e2e-${hashed()}', '${u}', 'The ${w}line held for quiet hours', now() + interval '30 days')`,
    `insert into circle_lines (subject_user_id, conversation_id, message_key) values ('${u}', '${c}', 'e2e-${hashed()}')`,
    // People messaging (PX10): a line of theirs to someone, by key and kind only, and a copy of
    // what someone sent them, kept as a made file that is not theirs to work on (A3).
    `insert into circle_messages (sender_user_id, receiver_user_id, receiver_conversation_id, message_key, kind, screen, sent_at) values ('${u}', '${u}', '${c}', 'px:e2e-${hashed()}', 'text', 'clean', now())`,
    `insert into made_files (conversation_id, user_id, market, kind, format, title, name, media_type, bytes, blob_key, received_from_user_id, expires_at) values ('${c}', '${u}', '${m}', 'document', 'pdf', 'The ${w}copy they sent', '${w}copy.pdf', 'application/pdf', 0, 'e2e-${hashed()}', '${u}', now() + interval '30 days')`,
    // 9D: a one-time link to the Mini App, spent, and a session that ran out.
    `insert into app_links (token_hash, user_id, channel, external_id, market, opening, expires_at, used_at) values ('${hashed()}', '${u}', 'telegram', 'e2e', '${m}', 'home', now() - interval '1 hour', now() - interval '2 hours')`,
    `insert into app_sessions (token_hash, user_id, channel, external_id, subject_hash, market, via, expires_at) values ('${hashed()}', '${u}', 'telegram', 'e2e', 'e2e', '${m}', 'link', now() - interval '1 hour')`,
    // SXR9: a mail they wrote to their agent, taken as their message, whose answer has not gone:
    // its subject, the address the answer goes back to and its id hold the word. Its line is not
    // planted, so no turn's reply can claim it while a scenario runs, and it ends a day on.
    `insert into agent_mail_messages (user_id, source_id, conversation_id, provider_event_id, reply_to, message_id, subject, expires_at) values ('${u}', 'em_${hashed()}', '${c}', 'telegram:agent-mail:em_${hashed()}', '${w}@example.com', '<${w}@mail.example.com>', 'Re: the ${w}mail trip', now() + interval '1 day')`,
  ];
}
