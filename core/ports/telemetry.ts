/**
 * Where spans and metrics go. Our own names live here, and nothing outside the `otlp`
 * adapter knows anyone else's, because OpenTelemetry's GenAI conventions are still in
 * Development and change under us (decision 30). The lists are closed: a span or a metric
 * that is not here cannot be emitted, and an attribute that is not here is dropped and
 * counted, because a free-form value is how a person's words get into a trace.
 */
import type { JsonValue } from "../control-plane/types";
import type { Ctl } from "./common";

/** The audit design's span list, plus `turn.dispatch`, which it has no row for. */
export const spanNames = [
  "turn",
  "webhook.verify",
  "webhook.dedupe",
  "identity.resolve",
  "gate.evaluate",
  "presence.signal",
  "burst.wait",
  "triage.decide",
  "ack.react",
  "media.normalize",
  "document.render",
  "image.generate",
  "voice.transcribe",
  "voice.speak",
  "memory.search",
  "memory.write",
  "turn.dispatch",
  "model.call",
  "tool.execute",
  "subagent.run",
  "search.query",
  "page.read",
  "browser.session",
  "browser.step",
  "vault.fill",
  // The live view (plan 3.16): hashed ids, codes and durations only, never a URL or a key.
  "live.offer",
  "live.claim",
  "live.session",
  "live.handback",
  "connector.call",
  "approval.wait",
  "style.guard",
  "disclosure.decide",
  "delivery.say",
  "job.background",
  // One conclusion of a worker's result, with the last stage it reached (RSA23, RSA66).
  "task.conclude",
  "judge.check",
  "compaction.run",
  "retention.purge",
  "erasure.run",
  "audit.checkpoint",
  // The coding workspace (observability plan 6.4, reserved for HX-D): one job on a machine,
  // and one command in it. Codes and durations only: never a path, a file, a command, a
  // package or a host, and an error tag only from `computeErrorTags`.
  "compute.job",
  "compute.exec",
] as const;
export type SpanName = (typeof spanNames)[number];

/**
 * The allow-list from section 4.2, plus a few the span table in 7.2 names. No URL, no
 * query, no name and no number in clear can be expressed here: `web_domain_ref` and
 * `source_ref` are keyed hashes, and a text value is a code by the time it is stored.
 */
export const spanAttributeNames = [
  "cell",
  "market",
  "subnational",
  "channel",
  "stage",
  "port",
  "adapter",
  "model",
  "host",
  "route",
  "reasoning_level",
  "prompt_version",
  "policy_version",
  "input_tokens",
  "output_tokens",
  "cached_tokens",
  "reasoning_tokens",
  "cost_micros",
  "cost_unknown",
  // Tries again an adapter made (`ctl.noteRetry`), and every request the call put on the wire,
  // each its own count (GRL5); and why a vendor last turned one away, a code from `vendorReasons`.
  "retry_count",
  "wire_calls",
  "vendor_reason",
  "ttft_ms",
  "outcome",
  "error_tag",
  "finish_reason",
  "tool_name",
  "tool_call_id",
  "effect_class",
  "tainted",
  "decision_id",
  "approval_id",
  "attachment_count",
  "bytes_bucket",
  "message_generation",
  "bubble_count",
  "source_count",
  "provider_response_id",
  "web_domain_ref",
  "deniedAt",
  "trigger",
  "step_kind",
  "filled_count",
  "items_bucket",
  "schedule_id",
  "row_count",
  "turn_key",
  "link_trace_id",
  // The unit of work a call served (a code from `core/telemetry/work.ts`), on `model.call`.
  "work",
  // Who the trace is for, as a group and never a person: founder, tester, public, synthetic
  // or none (OV26). Every span inside a trace carries it. `person_ref` is on neither list on
  // purpose, so a span or a point can never carry one (OV27).
  "population",
  // What a model call carried (CX-COUNT, decision IN13), on `model.call` only: the cache writes,
  // the fixed part, the tool list the route left off the wire, and which tool list it was as 8 hex
  // characters. And the length bucket of what a page read gave the model, on `page.read` (BA-COUNTS).
  // Each is closed in `core/telemetry/counters.ts`.
  "cache_write_tokens",
  "fixed_tokens",
  "unsent_tool_tokens",
  "tools_fingerprint",
  "text_bucket",
  // The prompt registry's version set a call's turn read (`ps-<16 hex>`), on `model.call` and
  // `triage.decide` (design 7). Closed in `core/telemetry/counters.ts`.
  "artifact_set",
  // What one browser step did, on `browser.step` (BW22): the site as its registrable domain
  // alone, in a frame or the page, whether it went on to another document or site, the reading's
  // channel, its time split into the screen's and the rest, and the guard's calls; the reading's
  // own on `page.read`. Why a browser tool or a page fetch was refused or failed, on
  // `tool.execute` (BW23), and how every job ended, on `job.background` (BW24). Each is
  // closed in `core/telemetry/counters.ts`: a list, a whole number or a domain's shape.
  "site_domain",
  "frame_kind",
  "followed",
  "see_channel",
  "screen_ms",
  "page_ms",
  "guard_calls",
  "reason_code",
  "stop_reason",
] as const;
export type SpanAttributeName = (typeof spanAttributeNames)[number];

export type SpanAttributes = Partial<
  Readonly<Record<SpanAttributeName, string | number | boolean | undefined>>
>;

/** What a caller hands over. The sanitizer decides what of it goes anywhere. */
export type TelemetryFields = Readonly<Record<string, JsonValue | undefined>>;

export type SpanOutcome =
  | "ok"
  | "failed"
  | "denied"
  | "skipped"
  | "blocked"
  | "degraded"
  | "duplicate"
  | "folded"
  | "unknown";

/** One finished span, as it goes to whichever adapters may have it. */
export interface SpanRecord {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string | undefined;
  readonly name: SpanName;
  /** Epoch ms. */
  readonly startedAt: number;
  readonly durationMs: number;
  readonly outcome: SpanOutcome;
  readonly errorTag?: string | undefined;
  readonly attributes: SpanAttributes;
}

/** Section 7.3. The labels below are the only ones, and none can name a person. */
export const metricNames = [
  "turn.stage.duration",
  "turn.ttft",
  "turn.delivered",
  "turn.delivered_beside_tools",
  "presence.latency",
  "reaction.latency",
  "job.silence_seconds",
  "task.started",
  "task.ended",
  "task.wall_ms",
  // A dead browser job taken up again, or why not (decision NL2): `outcome` says which.
  "task.resume",
  "judge.verdict",
  "judge.claim",
  "judge.latency",
  // The exit check of a worker's other words (RSA81): pieces asked, by where they go.
  "judge.exit",
  // The steering verdicts of a job's outside reads (RSA85): questions asked, by what they came to.
  "judge.steering",
  "judge.chat_check",
  "judge.chat_latency",
  "judge.compaction_check",
  "model.tokens",
  "model.cache_hit_ratio",
  "model.retries",
  "model.errors",
  "model.fallbacks",
  // A route went to the next adapter in its chain (decision BM4): off which, to which, and why.
  "model.route_moved",
  "cost.spend_micros",
  "cost.unknown_count",
  "cost.ceiling_hits",
  // A guard in `core/abuse` acted: `kind` says which, never who or what they said.
  "abuse.guard",
  "channel.outcome",
  "channel.line_health",
  "channel.opt_out_received",
  "channel.opt_out_latency",
  "approval.rate",
  "approval.latency",
  "policy.deny",
  "exception.use",
  "taint.blocks",
  // The provenance layer's findings (PV10, R2X9): codes only, never a value.
  "dataflow.finding",
  // A research worker's read: `outcome` read or refused, `kind` how it was named or why not.
  "research.fetch",
  // A comparison's plan (SXSY2-1): `outcome` grid, none (no options named), unread, or why the
  // decision layer stopped it (SXSY2-12, SXSY2-16), or bound to the plan a Start took up (SXSY2-15).
  "research.plan",
  // The plan put to them before a deep dive (SXSY2-10): `outcome` asked, or why not.
  "research.scope",
  // The pick across a planned comparison's options (SXSY2-8): `outcome` picked, none or failed.
  "research.pick",
  // Another message of theirs found on a job's made thing (SXS2-P1-6): `where` its asked line,
  // which is left off, or its body, which holds it back; `kind` what it was found in: the findings
  // both forms are made of, the page, the document or a code job's proof page.
  "made.other_turn",
  // A shop's page the reader was turned away from, tried in a real browser (SXSY3-1, SXSY3-2):
  // `kind` ours, `outcome` what that try came to.
  "shop.page_read",
  // Any job's public page the reader could not read, opened once more in our own browser
  // (SXSY3-14 to SXSY3-18): `kind` why (turned away, a robot check, a stated wait, a page of
  // nothing), `outcome` what came of it, or that the job's bound held it back.
  "page.browser_open",
  // A store's page against its own policy pages: `outcome` conflict, unverified, consistent or none.
  "commerce.fine_print",
  // A photo or an option card for them (wave 3d, T): `kind` photo or options, `outcome` how it went.
  "cards.sent",
  // A spoken reply (wave 4, D): `trigger` why it went (asked, voice_in, always), `outcome` how.
  "voice.reply",
  // A monitor's check (wave 4, E): `kind` price, reply, calendar or page, `outcome` what it came to.
  "monitor.check",
  // An automation's run (8B, AT2): `kind` what it read, `outcome` what it came to, `id` why unread.
  "automation.run",
  // A run's next commit step (AT4): `kind` calendar, `outcome` asked or done.
  "automation.step",
  // One sweep of automations (AT2), counted by `outcome`.
  "automation.sweep",
  // The weekly recap (AT12), counted by `outcome`.
  "automation.recap",
  // The trip copilot (9C, TR1 to TR10): a trip made (`kind` its source, `outcome` made, existing,
  // unread or past), a line it said (`kind` what, `outcome` sent, held, refused or a tap's action),
  // and a status read (`kind` the flight's state or unreadable, `outcome` read or failed).
  "trip.made",
  "trip.said",
  "trip.status",
  // A yes to our own offer that started its job in code (CC1): `kind` its action, `id` its source.
  "offer.taken",
  // An offer kept as a row, from any source (ER6): `kind` its source, `id` its action.
  "offer.kept",
  // Something done to an errand by its #n (ER3): `kind` job, watch and so on, `outcome` the action.
  "errand.control",
  // A chain (8A, CH1 onwards): planned (`kind` plain or budget, `id` its steps), started, ended
  // (`outcome` how, `id` why), and a watch's hit it took (`kind` the watch's kind).
  "chain.planned",
  "chain.started",
  "chain.ended",
  "chain.hit",
  // The investor desk (8G): one deck read by its own job, by market and `kind` (read or failed).
  "deal_flow.deck",
  // Their yes to our offer at the browser's press gate (RR4): `outcome` covered, or why not.
  "offer.pass",
  // A living message (LM5): `kind` job and so on, `outcome` sent, moved, changed or clock.
  "living.sent",
  "living.edited",
  // Anything in becomes an action (8C, AC5 and AC7): a card or a voice list sent, `kind` what it
  // was read as and `id` where it came from; a tap on one, `kind` what the button does.
  "action_card.sent",
  "action_card.tap",
  // The money desk (9B, MO1 to MO12), every label a closed code and never a figure or a name: a
  // card sent (`outcome`), a row kept (`kind` its kind, `id` its source's kind), a tap (`kind` what
  // it does), an invoice (`kind` its tax, `outcome` made or why not), a chaser (`outcome` shown or
  // sent) and a subscription's cancel (`outcome` asked, started, done or failed).
  "money.card",
  "money.kept",
  "money.tap",
  "money.invoice",
  "money.chaser",
  "money.cancel",
  // Wave 7's board and touches (BD1 to BD10), each with `outcome` and, where it says more, `kind`:
  // the board drawn (`trigger` auto, asked or morning), a reaction read as a shortcut, a stop pressed
  // under "Thinking…", a send held for its undo and how it ended, and a topic opened for an errand.
  "board.drawn",
  "reaction.shortcut",
  "thinking.stopped",
  "send.held",
  // A turn's reply a process died sending, settled by the sweep, and whether they were told (DL-1).
  "send.stuck_settled",
  "topic.opened",
  // A fixed line framed in their language (OH10): written and checked, reused, or refused and why.
  // Never the line, the frame or the language.
  "line_frame.outcome",
  // The sign-up page's funnel (design 6.7, FI1), by market, channel, `kind` the device and
  // `state` the page's state or a time bucket. Never a number or a name.
  "portal.view",
  "portal.gate",
  "portal.tap",
  "portal.start_refused",
  "portal.proof",
  "portal.expired",
  // The code by text (SMS1, SMS5), by `state`, and a country past its hour's ceiling.
  "portal.code",
  "portal.verify",
  "portal.code_capped",
  // The public waitlist's form on the landing site (JWL11), by `result`. Never a name or an address.
  "waitlist.lead",
  // The landing site's list's welcome note (WLM4), by `result`. Never a name or an address.
  "waitlist.welcome",
  // A founder's invite to a lead, mailed by the sweep (WLM31), by `result`. Never an address or a code.
  "waitlist.invite",
  // The chat asked their name or their email, once each, by `kind` (SMS7). Never the answer.
  "get_to_know.asked",
  // `onboarding.first_bubble` and `onboarding.first_real_ask` left this list (observability
  // plan 3.2): each fired once per account, so a raw point was one person's sign-up moment, and
  // points are not erased. Their times live on `usage_accounts`, deleted with the account.
  "injection.flagged",
  "output_guard.hits",
  "card.guard_hit",
  // A total a reply said beside its parts (RPL6), by `outcome`: readded, kept or unread.
  "reply.totals",
  "telemetry.unknown_attribute",
  "telemetry.content_canary",
  "disclosure.sent",
  "crisis.referral",
  "age.attempt",
  "age.success",
  "age.reversed",
  "age.circumvention",
  "rights.open",
  "rights.age_days",
  "erasure.duration",
  "export.duration",
  "audit.write_failures",
  "audit.gap_count",
  "audit.checkpoint_age_seconds",
  "audit.verify_failures",
  "retention.purged_rows",
  "retention.overdue_rows",
  "vendor.errors",
  "attestation.days_left",
  "declaration.review_days_left",
  // The live view (plan 3.16), labelled by market, channel, surface and outcome only.
  "live.open_ms",
  "live.first_frame_ms",
  "live.frame_rtt_ms",
  "live.fps",
  "live.bytes",
  "live.reconnects",
  "live.outcome",
  // Resources per service (observability plan 3.6). `class` is the service (agent, scheduler,
  // web, browser, postgres, ingress) and `instance` its replica, such as `agent-2`. Sampled every
  // 15 s and written once a minute: a gauge as the minute's highest, a counter as its change.
  "resource.cpu_seconds",
  "resource.memory_bytes",
  "resource.memory_limit_bytes",
  "resource.oom_kills",
  // A start after a stop, counted from the boot row (OV28): `kind` crash, memory or clean.
  "resource.restarts",
  "resource.heap_bytes",
  "resource.event_loop_p99_ms",
  // Bytes through the container's own interface, `kind` tx or rx.
  "network.bytes",
  // The database and the queue, read by the scheduler: `class` is a table class on `db.bytes`,
  // `state` a connection state. Never a query's text, and never a job's payload.
  "db.bytes",
  "db.connections",
  "db.cache_hit_ratio",
  "db.deadlocks",
  "queue.due",
  "queue.oldest_seconds",
  "host.disk_free_bytes",
  "host.disk_free_share",
  // Our browser pod, from its supervisor (`kind` the kill's reason, or total and largest on
  // memory), and the seconds each browser stayed open, by `market` and `population`.
  "browser.open",
  "browser.memory_bytes",
  "browser.kills",
  "browser.seconds",
  // How much is happening at once, sampled by the scheduler (3.7): `kind` on tasks.
  "load.turns_in_flight",
  "load.tasks_running",
  "load.browsers_open",
  // Each message in at the door, by `market`, `channel`, `kind` and `population`. No local hour
  // and no weekday: when people use it comes from the usage meter's weekly aggregate (OV32).
  "turn.inbound",
  // Nothing is lost in silence (3.2): a record a buffer had to drop (`type` span, point,
  // cost_row, send_row, usage_row or too_old), a batch an adapter refused (`adapter`), and how
  // far a rollup drifted from what it sums (`type`).
  "telemetry.dropped",
  "telemetry.export_failed",
  "telemetry.rollup_drift",
  // Every 4xx a vendor sends, as its status from a closed list (OV12), never a body.
  "vendor.refusals",
  // A place in our own code failed, `type` from the closed list of failure places.
  "ops.failure",
  // A person's app connection, for the operators and never in chat (OLK23), by `app` and market
  // alone: a connect whose code never came within its hold, and an app whose first read within a
  // day of connecting failed as not connected or refused (`outcome`). Each pages AL8.
  "apps.connect_unfinished",
  "apps.first_read_failed",
  // Days until an adapter's price table is due to be read again, or past its `validUntil`.
  "price.review_days_left",
  // The coding workspace (6.4, reserved for HX-D): machines by `state`, how long a claim, a
  // command, a restore and the wait took (`outcome` on a command), a kill by `kind`, and how
  // big a snapshot is. No path, file, command, package or host ever goes on one.
  "compute.machines",
  "compute.claim_ms",
  "compute.exec_ms",
  "compute.restore_ms",
  "compute.queue_wait_ms",
  "compute.kill",
  // 1 while a runner refuses new machines because its disk is not measured (147, B2V22).
  "compute.disk_unmeasured",
  "compute.snapshot_bytes",
  // Every file that crosses a code job's machine: in from where, back out or refused, and each
  // picture sized for the model, by `kind`, `outcome` and a refusal's `type` (HX-E, decision HX14).
  "compute.files",
  // A person's workspace as counts, each time it is read whole (HX172): its files and its bytes by
  // place (`kind`: in, out, projects or jobs) and its long jobs by `state`. Never a ref, a name, a
  // path or a kind of file; every label is closed in `core/telemetry/compute.ts` (HX140).
  "workspace.files",
  "workspace.bytes",
  "workspace.jobs",
  // The EQ round's points, for what we did and never what someone said (EQ17, EQ62): a sentence
  // trimmed, a warm line swapped in, a follow-up sent or held, check-ins stopped or resumed, a
  // moment done. Each label is closed in `core/telemetry/eq.ts`. What comes from someone's words
  // (the mode, the `ties` line, a withheld follow-up) is a day count there, and never a point.
  "eq.trim",
  "eq.guard_swap",
  "eq.followup",
  "eq.checkins",
  "eq.moment",
  // The beta-gate round's counters, every name its rows read, landed at once (consolidated plan
  // 7.2; decision IN12). Each label is closed in `core/telemetry/counters.ts`, which says which row
  // reads a name and where it is emitted. What comes from someone's words is a day count there,
  // and never a name here.
  "turn.tools",
  "turn.route",
  "turn.first_bubble",
  "turn.bubbles",
  // The "On it" line for long work where one reply holds (SXS2-S2-8).
  "turn.on_it",
  "crisis.read",
  "crisis.tool_first",
  "model.sentinel",
  "model.hedge",
  "model.headers_ms",
  "routine.held",
  "result.send",
  "result.lost",
  "task.queue_ms",
  "task.e2e_ms",
  "task.calls",
  "task.requeue",
  "task.fenced",
  "monitor.fenced",
  "browser.busy",
  "browser.run",
  "browser.run_steps",
  "fanout.read",
  "tool.output",
  "judge.held",
  "tool.repeat_failure",
  "memory.merge",
  "memory.save_refused",
  "memory.lines",
  "forget.rows",
  "forget.identifiers_added",
  "decide.value_only",
  "triage.answered",
  "card.reference",
  // ON-RECOGNITION's three, which BG-2's integrator added (B2X5): codes only, never a name.
  "monitor.reply_match",
  // What a subject watch's read-out came to (round 7, R7-13): a code, never a value or a word.
  "monitor.pull",
  // An errand's replies (ae-r1, AE9): a placed reply's kind, landing to the line in ms by push or
  // poll, and per errand a line said or a record moved silently. Codes only, never a word.
  "monitor.reply_kind",
  "monitor.reply_latency_ms",
  "errand.notify",
  "errand.silent",
  // An automatic acknowledgement read whole before an escalation may rest on it (esc, EX11): what
  // the read came to, a closed code, never a word of the mail.
  "errand.read_whole",
  // An errand's case card brought up to date (er-r4, EC1): what the living message came to.
  "errand.card",
  // An errand resolved and escalated (er-r56): the provisional reading's leg and whether it matched
  // the party's own answer, the close, the answer filed on a trip, and the escalation step offered,
  // drafted and sent. Counts, never content.
  "errand.provisional",
  "errand.provisional_matched",
  "errand.closed",
  "errand.trip_filed",
  "errand.escalation_offered",
  "errand.escalation_drafted",
  "errand.escalation_sent",
  // A portal step they said they lodged, by its step (esc-windows, ESW6): their tap, nothing sent.
  "errand.escalation_lodged",
  // A step on their own choice whose link [Take it further] showed, by its step (ESW7, ESW19):
  // nothing drafted, stored or sent.
  "errand.escalation_further",
  // Why an escalation's tap drafted or sent nothing (esc, EX8): a closed code each.
  "errand.escalation_held",
  // A reply's line said again after a process died mid-send (core-build, AE133): a count.
  "errand.retold_uncertain",
  // A watch parked on a lapsed sign-in (ae-r2, AE62): parked, woken by a reconnect, or expired
  // unrenewed. Codes and counts only.
  "monitor.parked_connection",
  "circle.person_resolved",
  "trip.reference_link",
  // What a bill's sums came to in code, which BG-3's integrator added (B3X4): a code, never a figure.
  "bill.check",
  // The label on what a session read (SEC-KEEP-LABEL, decisions LA2 to LA5), names nobody foresaw,
  // added by BG4-F: each write of the label (p_w), what became of it when a summary was written
  // (p_c), and a session the framework started in place of a stranded one. Codes only.
  "taint.write",
  "taint.compaction",
  "replaced.tainted",
  // The content screen's reads (decisions GU1, WGD4), names nobody foresaw, added by W2: each text
  // screened by verdict and source, its wall time, a window left unread by reason, and the sandbox
  // refusing or shutting the network on what a screened text supplied. Codes only, never words.
  "content_screen.checks",
  "content_screen.check_ms",
  // A read already made of the very same words, met again and noted on the session (SCX4).
  "content_screen.kept",
  // The longest a queued read's checks waited for the guard's slots (BOD10, BOV14).
  "content_screen.slot_wait_ms",
  "content_screen.unread",
  // A search result the guard failed on or did not answer, asked once more (WSS11), by what that
  // came to: passed, held, still unchecked, cut off, or no time left to ask. Codes only.
  "content_screen.search_retry",
  // A picture of something asked for by what it shows (PIC2), by how it ended: codes only.
  "picture.of",
  // Each window that held, once, by its copy, the guard's category and the score's band (CO-7).
  "content_screen.held",
  // A held read's second read (C3): `outcome` agrees (the session escalates), differs (a clear
  // no: the part stays held, nothing else follows) or unread (it escalates). Codes only.
  "content_screen.second_read",
  // A browser reading's hold the guard could not place, read on the decision layer (SRH15):
  // `outcome` released (its clear no) or kept (the hold stays whole). Codes only.
  "content_screen.placing",
  // A coordinator's question with its own recommended choice (C3): `outcome` asked (it went to
  // them) or went_ahead (not theirs alone to answer: it went ahead with that choice). Codes only.
  "ask.recommended",
  // A tool call refused in the run of a routine that only looks things up (RV-2).
  "routine.only_reads_refused",
  "sandbox.screen_hold",
  // The online step check before a costly step (VR, decision WVR3): `outcome` its decision
  // (proceed, ask or stop) and `kind` its reason, a closed code; and how long it took.
  "steps.check",
  "steps.check_ms",
  // A booking's field reading before its yes (ST item 5, WVR7): `kind` the field, `outcome` the
  // act / ask / hand-off rule's call on it. Codes only, never a value.
  "fields.read",
  // Memory search and local OCR on this machine (MS, decisions WMS5 and WMS9): a recall's wall
  // time by outcome (ranked, none, fallback, off), the wordings a write embedded by what the
  // supersede check did, and a picture's local reading by outcome. Codes and counts, never words.
  "memory.recall_ms",
  "memory.vectors",
  "ocr.read_ms",
  // People messaging (PX, v0.19.0; plan 2.8): a name, a request, a group, a line or a thing to
  // someone, a reply routed back, a guard's call and a take-back. Closed codes only, never a name,
  // a handle, a word or a file's name (OV8, OV18); closed in `core/telemetry/counters.ts`.
  "people.name",
  "people.request",
  // A sign-up through a founder's invite link, by outcome (WD6).
  "invites.link",
  "people.list",
  "people.message",
  "people.reply",
  "people.guard",
  "people.forget",
  // Why no reaction went on a message (P5, KV4): its closed code alone, closed in
  // `core/telemetry/counters.ts`.
  "reaction.skipped",
  // Gmail's push (GPU11): a ping's outcome, a look's, how many monitors a look woke, a watch's
  // lifecycle, and publish to look in ms. Counts and codes only, never an address, an id or a hash.
  "mail_push.ping",
  "mail_push.look",
  "mail_push.woke",
  "mail_push.watch",
  "mail_push.lag_ms",
  // A safety read that found mail in the inbox no ping announced (round 7's cold check): that
  // mailbox's pushes stopped reaching us, or Google dropped one. A count and the market; AL8 pages.
  "mail_push.missed",
  // The requests one call to someone's own mailbox put on the wire (round 7, R7-7): `kind` the
  // consumer it served, a code from `mailConsumers`. A count, never a mailbox, an id or a word.
  // And how each consumer came by its mail: a look's batch, a read of its own, or no read at all.
  "mail.calls",
  "mail.consumer_read",
  // The reconnect line inside a reply (GPU18): `state` soon or lapsed, `outcome` how it went.
  "connect.reconnect_line",
  // Telling someone their own address, once (AMH13, AMH19): the note, or told, as a code.
  "agent_mail.address_told",
  // The one offer of iMessage on Telegram (IMO9): what a reply's offer came to, as a code.
  "channel.link_offer",
  // A second look (SLK13): queued, skipped, started and its wait, decided, changed, parked,
  // stopped, and what it cost. Codes and counts only, never what it looked at.
  "second_look.queued",
  "second_look.skipped",
  "second_look.started",
  "second_look.wait_ms",
  "second_look.decided",
  "second_look.changed",
  "second_look.parked",
  "second_look.stopped",
  "second_look.cost_micros",
  // The prompt registry's runtime gate (design 5.3, PRG20, PRG22): per model call, a bound model's
  // included, how many of its texts
  // came in as plain words and not as registered text, by the kind of text. A count, never a word.
  "registry.unregistered",
  // The held-read store and the reads done ahead (the speed design's first round, SXS2-S1-4): a
  // person's own read served from what was kept, the same read on its way, or read, and a drop
  // and why; a read ahead started, what came of it, and the time a take saved. Codes, counts and
  // times only, closed in `core/telemetry/counters.ts`.
  "read.cache",
  "speculation.started",
  "speculation.outcome",
  "speculation.saved_ms",
  // Triage's fifth part (step S2, the design's `triage.first_read`): the read it named likeliest, or
  // none, by the band of the chance it gave, for the calibration a release reads. Codes only.
  "triage.first_read",
  // A job's read of their own records (OWN2, OWN11): which source, how it went and how it was
  // reached, the rows it handed back and the calls it made. Codes and counts only.
  "records.read",
  "records.rows",
  "records.calls",
  // A count's second read of first-time senders (QCN14): moved, kept or unanswered, counts only.
  "records.sender_kinds",
  // Whom a count of who went quiet includes (QCN50 to QCN53): asked, said, chosen, the first choice
  // while the question stands, or a reading that failed. Codes only.
  "records.quiet_scope",
  // The shape a job's answer went in, full or short, and its length in characters (OWN5, OWN11).
  "answer.shape",
  "answer.chars",
  // A document a job made, by what its check came to (RSA40 to RSA43, RSA65, RSA97, RSA100).
  "result.document",
  // A model's sentences read for a file said to be here where none goes: kept, dropped, none left
  // (RSA101). Codes only.
  "answer.file_promise",
  // A composed answer's sentences that fail by form, read on the decision layer, by yes or no
  // (OWN186, CBF5). Codes and counts only.
  "answer.composed_read",
  // The parts of a made document its check cut, by reason, and whether it went made again or was
  // held whole (RSA102). Codes and counts only.
  "result.document_cut",
  // Why a made document with a part cut was held whole (RSA102). Codes only.
  "result.document_hold",
  // Whether an answer was read as giving fewer of the things they named than they asked for, and
  // said so first (RSA108). Codes only.
  "answer.count_short",
] as const;
export type MetricName = (typeof metricNames)[number];

export const metricLabelNames = [
  "market",
  "channel",
  "adapter",
  "model",
  "route",
  "outcome",
  "error_tag",
  "stage",
  "kind",
  "result",
  "step",
  "id",
  "surface",
  "trigger",
  "state",
  "method",
  "class",
  "type",
  // A group, never a person (OV26). A point with no trace, such as a resource sample, is `none`.
  "population",
  // A replica's code from its container's host name, such as `agent-2`. Never a person.
  "instance",
  // Who was reading when a planted line was taken out (`injection.flagged`: a person's turn, a
  // worker, a routine or the browser), and which gate raised an approval and why (`approval.rate`).
  // Each a closed code (safety-security area 7 (e) and (f); decisions EV7, LA9).
  "mode",
  "gate",
  "hold",
  // A data-flow finding's code, its verdict and the slot it was on (`dataflow.finding`), each a
  // closed code (field round 2's verify, F2Y8).
  "code",
  "verdict",
  "slot",
  // People messaging's points (plan 2.8), each a closed code: a line's way (`to`: person or list)
  // and why it did not go (`reason`), a reply's way back (`via`), which guard spoke (`guard`), a
  // take-back's reach (`scope`) and what a group did (`action`). Never who, never words.
  "to",
  "reason",
  "via",
  "guard",
  "scope",
  "action",
  // A chance's tenth, `0.0` to `0.9` (`triage.first_read`, step S2): a band, never a person's words.
  "band",
  // Which check took a claim out as steered (`judge.claim`, OWN11): the list, the screen, the
  // model, or a read nobody finished. A closed code.
  "by",
  // Which read a held read's second read was (`content_screen.second_read`, OWN222): the session's
  // escalation, or the release of our own held words. A closed code. The counter named it from
  // OWN222 on and this list did not, so the hub dropped it and paged AL8 on every second read (TLB1).
  "use",
  // An errand escalation's step (`errand.escalation_offered` and its four neighbours) and why one
  // was held (`errand.escalation_held`), each a closed code. Named by their counters and missing
  // here until the counters' own type began to refuse a label this list does not hold (TLB1).
  "rung",
  "why",
] as const;
export type MetricLabelName = (typeof metricLabelNames)[number];

/**
 * The only error tags a compute span or point may carry (6.4). A tag from `errorTagOf` could be
 * the name of an exception the person's own code defined in the sandbox, so a compute emitter
 * passes its cause through `computeErrorTag` instead.
 */
export const computeErrorTags = [
  "timeout",
  "oom",
  "killed",
  "exit_nonzero",
  "network_denied",
  "disk_full",
  "cancelled",
  "runner_unavailable",
  "admission_refused",
  "snapshot_failed",
  "restore_failed",
  "unexpected",
] as const;
export type ComputeErrorTag = (typeof computeErrorTags)[number];

/**
 * Why a machine was ended against its session's will, as `compute.kill`'s `kind` (6.4): its wall
 * time, the dead-man switch (idle or an orphan), memory, disk, its boundary, or the app's reaper.
 */
export const computeKillKinds = [
  "timeout",
  "deadman",
  "oom",
  "disk",
  "boundary",
  "reaper",
] as const;
export type ComputeKillKind = (typeof computeKillKinds)[number];

/** The status codes `vendor.refusals` counts by name. Every other 4xx is `status_4xx` (OV12). */
export const refusalStatuses = [
  400, 401, 402, 403, 404, 408, 409, 413, 422, 429,
] as const;

/** `telemetry.dropped`'s `type`: what was lost. Nothing else may go there. */
export const droppedRecordTypes = [
  "span",
  "point",
  "cost_row",
  "send_row",
  "usage_row",
  "too_old",
] as const;
export type DroppedRecordType = (typeof droppedRecordTypes)[number];

export type MetricLabels = Partial<
  Readonly<Record<MetricLabelName, string | undefined>>
>;

export interface MetricPoint {
  readonly name: MetricName;
  readonly value: number;
  readonly labels: MetricLabels;
  /** Epoch ms. */
  readonly at: number;
}

/**
 * Where the `db` adapter writes. It is handed in, because an adapter does not import the
 * database layer. What it holds is closed sets and durations, never content.
 */
export interface TelemetrySink {
  writeSpans(spans: readonly SpanRecord[]): Promise<void>;
  writeMetrics(points: readonly MetricPoint[]): Promise<void>;
}

export interface TelemetryPort {
  exportSpans(spans: readonly SpanRecord[], ctl: Ctl): Promise<void>;
  exportMetrics(points: readonly MetricPoint[], ctl: Ctl): Promise<void>;
}
