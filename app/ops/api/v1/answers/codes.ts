/**
 * The closed lists every code in an answer is checked against before it is shown (decision
 * OV19; review finding A5). The write-side pattern lets a one-word message, a file name, an
 * email's local part and a phone number through, so a pattern only pre-filters here: a verdict
 * needs the value on its own list. A value off its list becomes `null`, is counted in the
 * answer's `suppressedValues`, and is counted again on `telemetry.content_canary{type: api}`,
 * which pages (AL8).
 *
 * Two lists are knowingly partial, so a value off them is folded into `other` and counted in the
 * answer but not on the canary: models (the full list is the adapters' price tables, which the
 * web app may not import) and error tags (only `status_<nnn>` and the workspace's own closed list
 * are served by name until a catalogue generated from the source exists). Neither can carry a
 * person's words: both come from our own code and config, never from a request.
 */
import controlPlane from "@config/control-plane";
import { costs } from "@config/costs";
import { tools } from "@config/tools";
import { legalCounterMetrics } from "@core/audit/retention";
import { chainCandidates } from "@core/control-plane/decide";
import {
  channelIdSchema,
  decideFamilySchema,
  llmRouteSchema,
  portIdSchema,
} from "@core/control-plane/types";
import type { ControlPlane } from "@core/control-plane/types";
import { vendorReasons } from "@core/ports/common";
import type { CallUsage } from "@core/ports/common";
import type { CompleteResult } from "@core/ports/llm";
import {
  computeErrorTags,
  metricNames,
  spanNames,
} from "@core/ports/telemetry";
import type { MetricName, SpanName, SpanOutcome } from "@core/ports/telemetry";
import {
  computeExecOutcomes,
  computeFileOutcomes,
} from "@core/telemetry/compute";
import {
  counterPointOutcomes,
  counterPointRoutes,
} from "@core/telemetry/counters";
import { eqPointOutcomes } from "@core/telemetry/eq";
import { populations } from "@core/telemetry/population";
import {
  channelAbortedTag,
  channelTimeoutTag,
  isTelemetryCode,
} from "@core/telemetry/sanitize";
import { workCodes } from "@core/telemetry/work";
import {
  writtenLabelValues,
  writtenSpanLists,
} from "@core/telemetry/written-lists";
import { turnRouteSchema } from "@core/turn/triage";
import { noLabel } from "@db/services/observability/series";

/** Every outcome a span can end in. A record, so a new one cannot be missed here. */
const outcomeSet: Readonly<Record<SpanOutcome, true>> = {
  ok: true,
  failed: true,
  denied: true,
  skipped: true,
  blocked: true,
  degraded: true,
  duplicate: true,
  folded: true,
  unknown: true,
};

const attemptSet: Readonly<Record<NonNullable<CallUsage["attempt"]>, true>> = {
  first: true,
  sentinel: true,
  rerun: true,
  retry: true,
  // A hedged call's second copy, metered as its own attempt (HEDGE, BG2-S).
  hedge: true,
  // A read done ahead's first try, before anyone asked (SXS2-S1-2).
  speculative: true,
};

/** The port's own spelling, beside the framework's the meter stores (`writtenSpanLists`). */
const portFinishReasonSet: Readonly<
  Record<CompleteResult["finishReason"], true>
> = {
  stop: true,
  tool_calls: true,
  length: true,
  refused: true,
  error: true,
};

/**
 * Names the API never serves, on any endpoint (review finding D9). The legal counters are read
 * only through their reviewed reports, and in a small market one minute's referral is one
 * person's crisis. Safety, abuse and injection signals stay hourly and internal. A rights request,
 * an erasure and an export are each one person, and the first bubble and first real ask fire once
 * per account, so each raw point is one person's moment.
 */
export const neverServedMetrics: ReadonlySet<string> = new Set([
  ...legalCounterMetrics,
  "abuse.guard",
  "injection.flagged",
  "output_guard.hits",
  "taint.blocks",
  "rights.open",
  "rights.age_days",
  "erasure.duration",
  "export.duration",
  "onboarding.first_bubble",
  "onboarding.first_real_ask",
  // The beta-gate round's (IN12): the danger reading's timing is a safety signal, kept internal
  // like the others above, and a forget is one person's request, like a rights request.
  "crisis.read",
  "crisis.tool_first",
  "forget.rows",
  "forget.identifiers_added",
  // The label on what a session read (LA5): safety signals, internal like `taint.blocks`.
  "taint.write",
  "taint.compaction",
  "replaced.tainted",
  // The provenance layer's findings (PV10): a safety signal, internal like `taint.blocks`.
  "dataflow.finding",
  // The content screen's verdicts, times and the sandbox's holds (WGD4): safety signals, internal
  // like `taint.blocks`.
  "content_screen.checks",
  "content_screen.check_ms",
  // A kept read met again (SCX4): a safety signal, internal like the others.
  "content_screen.kept",
  // How long a queued read waited for the guard's slots (BOV14): internal, like the others.
  "content_screen.slot_wait_ms",
  "content_screen.unread",
  // A search result asked again (WSS11): a safety signal, internal like the others.
  "content_screen.search_retry",
  // What held a window, as codes (CO-7): a safety signal, internal like the others.
  "content_screen.held",
  // A held read's second read, as codes (C3): a safety signal, internal like the others.
  "content_screen.second_read",
  // A browser reading's unplaced hold read on the decision layer (SRH15): internal like the others.
  "content_screen.placing",
  // Whether a question with a recommended choice went to them or went ahead (C3): internal.
  "ask.recommended",
  // A call refused in a routine that only looks things up (RV-2): internal like `taint.blocks`.
  "routine.only_reads_refused",
  // A reply a process died sending, settled (DL-1, the harness builder's): on a small bot one
  // `told` is one person's failed turn, so it stays internal until someone weighs serving it.
  "send.stuck_settled",
  "sandbox.screen_hold",
  // The online step check's verdicts on a costly step, and its time (WVR1 to WVR3): a safety
  // signal on what the agent was about to do, internal like `content_screen.checks` (R3BX).
  "steps.check",
  "steps.check_ms",
  // People messaging (PXI7): a line's reasons hold `crisis` and `minor` and a request's `blocked`,
  // each one person's moment in a small market; the guards are safety signals; and a take-back is
  // one person's request, like `forget.rows`.
  "people.message",
  "people.request",
  "people.guard",
  "people.forget",
  // A sign-up through a founder's invite link (WD6): a handful a day, each one friend's sign-up,
  // so it stays internal, as a people request does.
  "invites.link",
  // Why no reaction went (P5, KV4): its codes hold `crisis_near` and `danger_not_none`, a safety
  // signal on one person's message, internal like `crisis.read`.
  "reaction.skipped",
]);

/** Spans the API never serves by name: a run of the erasure is one person's request. */
const neverServedSpans: ReadonlySet<string> = new Set([
  "erasure.run",
  "disclosure.decide",
]);

/**
 * The metric names `/series` and the stream may serve, by name (decision OV19). A new name on the
 * port is served only once someone puts it here or on the list above: the test beside this fails
 * until every name on the port is on exactly one of the two, so nothing is served by default.
 */
const servedMetricNames = [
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
  "task.resume",
  "judge.verdict",
  "judge.claim",
  "judge.latency",
  "judge.exit",
  "judge.steering",
  "judge.chat_check",
  "judge.chat_latency",
  "judge.compaction_check",
  "model.tokens",
  "model.cache_hit_ratio",
  "model.retries",
  "model.errors",
  "model.fallbacks",
  // A model route that moved to the next adapter in its chain, by fixed codes (decision BM4).
  "model.route_moved",
  "cost.spend_micros",
  "cost.unknown_count",
  "cost.ceiling_hits",
  "channel.outcome",
  "channel.line_health",
  "channel.opt_out_received",
  "channel.opt_out_latency",
  "approval.rate",
  "approval.latency",
  "policy.deny",
  "exception.use",
  "research.fetch",
  // A comparison's plan, the plan put to them first and its pick (SXSY2-1, SXSY2-10, SXSY2-8):
  // by a closed code and the market, never what was compared.
  "research.plan",
  "research.scope",
  "research.pick",
  // Another message of theirs found on what a job made (SXS2-P1-6): where and on what, by closed
  // codes and the market, never whose words or which job.
  "made.other_turn",
  // A shop's page read in a real browser after the reader was turned away (SXSY3-1, SXSY3-13): by
  // which try, a closed outcome and the market, never the shop, the page or what it said.
  "shop.page_read",
  // Any job's page opened once more in our own browser (SXSY3-18): why, a closed outcome and the
  // market, never the site, the page or what it said.
  "page.browser_open",
  "commerce.fine_print",
  "cards.sent",
  "voice.reply",
  "monitor.check",
  "automation.run",
  "automation.step",
  "automation.sweep",
  "automation.recap",
  "offer.taken",
  "offer.kept",
  "errand.control",
  "chain.planned",
  "chain.started",
  "chain.ended",
  "chain.hit",
  "deal_flow.deck",
  "offer.pass",
  "living.sent",
  "living.edited",
  "action_card.sent",
  "action_card.tap",
  // The money desk's counts by code only: a card's kind and outcome, a row kept by its source's
  // kind, a tap's action, an invoice's, a chaser's and a cancel's outcome; never a figure, payee
  // or line (9B, MO16).
  "money.card",
  "money.kept",
  "money.tap",
  "money.invoice",
  "money.chaser",
  "money.cancel",
  // The trip copilot's counts by code only: a trip made by its source, a line said by what it
  // was, a status read by the flight's state; never a flight, a place or a time (9C, TR1).
  "trip.made",
  "trip.said",
  "trip.status",
  "board.drawn",
  "reaction.shortcut",
  "thinking.stopped",
  "send.held",
  "topic.opened",
  "line_frame.outcome",
  "portal.view",
  "portal.gate",
  "portal.tap",
  "portal.start_refused",
  "portal.proof",
  "portal.expired",
  // The code by text: each send's and each typed code's state, and a country past its hour's
  // ceiling, by market (SMS1, SMS5); and the chat's get-to-know asks by kind, never the answer (SMS7).
  "portal.code",
  "portal.verify",
  "portal.code_capped",
  // The landing site's waitlist by result alone, never a name or an address (JWL11).
  "waitlist.lead",
  // Its welcome note by result alone (WLM4).
  "waitlist.welcome",
  // Its invites by result alone (WLM31).
  "waitlist.invite",
  "get_to_know.asked",
  "card.guard_hit",
  "telemetry.unknown_attribute",
  "telemetry.content_canary",
  "audit.write_failures",
  "audit.gap_count",
  "audit.checkpoint_age_seconds",
  "audit.verify_failures",
  "retention.purged_rows",
  "retention.overdue_rows",
  "vendor.errors",
  "attestation.days_left",
  "declaration.review_days_left",
  "live.open_ms",
  "live.first_frame_ms",
  "live.frame_rtt_ms",
  "live.fps",
  "live.bytes",
  "live.reconnects",
  "live.outcome",
  "resource.cpu_seconds",
  "resource.memory_bytes",
  "resource.memory_limit_bytes",
  "resource.oom_kills",
  "resource.restarts",
  "resource.heap_bytes",
  "resource.event_loop_p99_ms",
  "network.bytes",
  "db.bytes",
  "db.connections",
  "db.cache_hit_ratio",
  "db.deadlocks",
  "queue.due",
  "queue.oldest_seconds",
  "host.disk_free_bytes",
  "host.disk_free_share",
  "browser.open",
  "browser.memory_bytes",
  "browser.kills",
  "browser.seconds",
  "load.turns_in_flight",
  "load.tasks_running",
  "load.browsers_open",
  "turn.inbound",
  "telemetry.dropped",
  "telemetry.export_failed",
  "telemetry.rollup_drift",
  "vendor.refusals",
  "ops.failure",
  "price.review_days_left",
  "compute.machines",
  "compute.claim_ms",
  "compute.exec_ms",
  "compute.restore_ms",
  "compute.queue_wait_ms",
  "compute.kill",
  "compute.disk_unmeasured",
  "compute.snapshot_bytes",
  // Files in and out of a code machine, by kind, outcome and a refusal's code: counts, never a
  // name or a path (HX-E, XE8).
  "compute.files",
  // A person's workspace as counts by place and job state (HX172), served only as aggregates and
  // under the small-cell rule like every other name here.
  "workspace.files",
  "workspace.bytes",
  "workspace.jobs",
  // The EQ round's points (EQ17, EQ62): what we did, by a closed code, under the small-cell rule
  // like every name here. What comes from someone's words is a day count, never one of these.
  "eq.trim",
  "eq.guard_swap",
  "eq.followup",
  "eq.checkins",
  "eq.moment",
  // The beta-gate round's points (IN12), every label closed in `core/telemetry/counters.ts`: what
  // our own code did, by a closed code, under the small-cell rule like every name here.
  "turn.tools",
  "turn.route",
  "turn.first_bubble",
  "turn.bubbles",
  // The "On it" line for long work where one reply holds (SXS2-S2-8).
  "turn.on_it",
  // A picture of something asked for by what it shows (PIC2), by how it ended.
  "picture.of",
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
  "decide.value_only",
  "triage.answered",
  "card.reference",
  // ON-RECOGNITION's three (B2X5): what our own matching did, by a closed code.
  "monitor.reply_match",
  // What a subject watch's read-out came to (R7-13), by a closed code, never a value.
  "monitor.pull",
  "circle.person_resolved",
  "trip.reference_link",
  // What a bill's sums came to in code (B3X4).
  "bill.check",
  // What a reply's total beside its parts came to in code (RPL6): readded, kept or unread.
  "reply.totals",
  // Memory search and local OCR on this machine (WMS5, WMS9): times and counts by a closed code.
  "memory.recall_ms",
  "memory.vectors",
  "ocr.read_ms",
  // A table's date, time, party and place read before its yes, by field and call (WVR7).
  "fields.read",
  // People messaging (PXI7): names set, groups changed and replies routed, by a closed code.
  "people.name",
  "people.list",
  "people.reply",
  // Gmail's push (GPU11) and the reconnect line in a reply (GPU18): what our own code did, by a
  // closed code and the market, never an address, an id or a hash.
  "mail_push.ping",
  "mail_push.look",
  "mail_push.woke",
  "mail_push.watch",
  "mail_push.lag_ms",
  // A safety read that found mail no ping announced (round 7's cold check), by the market: AL8.
  "mail_push.missed",
  // One history read feeds every mail consumer (R7-7): each mail call's requests by the consumer
  // it served, and how each consumer came by its mail, by a closed code and the market.
  "mail.calls",
  "mail.consumer_read",
  "connect.reconnect_line",
  // Telling someone their own address, once (AMH13, AMH15, AMH19): the note or told, by a closed
  // code and the market, never the address or the name it was made from.
  "agent_mail.address_told",
  // The one offer of iMessage on Telegram (IMO9): what a reply's offer came to, by a closed code
  // and the market, never who or what they said.
  "channel.link_offer",
  // An errand's replies (ae-r1, AE9): a placed reply's kind, landing to the line by push or poll,
  // and per errand a line said or a record moved silently. Codes and counts only.
  "monitor.reply_kind",
  "monitor.reply_latency_ms",
  "errand.notify",
  "errand.silent",
  // An automatic acknowledgement read whole before an escalation may rest on it (esc, EX11): what
  // the read came to, a closed code, never a word of the mail.
  "errand.read_whole",
  // An errand's case card brought up to date (er-r4, EC1), and an errand resolved and escalated
  // (er-r56, ES10): the provisional reading's leg, the close, a trip's answer and the steps offered,
  // drafted and sent, by a closed code and the market, never what any of them said.
  "errand.card",
  "errand.provisional",
  "errand.provisional_matched",
  "errand.closed",
  "errand.trip_filed",
  "errand.escalation_offered",
  "errand.escalation_drafted",
  "errand.escalation_sent",
  // A portal step they said they lodged, by its step (esc-windows, ESW6): their tap, nothing sent.
  "errand.escalation_lodged",
  // A step on their own choice whose link [Take it further] showed, by its step (ESW7, ESW19).
  "errand.escalation_further",
  // Why a tap drafted or sent nothing (esc, EX8): a closed code, never what anyone wrote.
  "errand.escalation_held",
  // A reply's line said again after a process died mid-send (core-build, AE133): a count.
  "errand.retold_uncertain",
  // A watch parked on a lapsed sign-in, woken on the reconnect, or ended unrenewed (ae-r2, AE62).
  "monitor.parked_connection",
  // A second look (SLK13): queued, ran, changed, parked, stopped and what it cost, by a closed
  // code and the market, never what it looked at.
  "second_look.queued",
  "second_look.skipped",
  "second_look.started",
  "second_look.wait_ms",
  "second_look.decided",
  "second_look.changed",
  "second_look.parked",
  "second_look.stopped",
  "second_look.cost_micros",
  // The prompt registry's runtime gate (PRG20): how many of a call's texts were plain words, by
  // the kind of text and the market. Our own code's, never a person's words.
  "registry.unregistered",
  // The held-read store and the reads done ahead (SXS2-S1-4): how a person's own read was served,
  // what dropped kept reads, and per kind and what started it, reads ahead started, what came of
  // each and the time a take saved. Codes, counts and times, never a query or what was read.
  "read.cache",
  "speculation.started",
  "speculation.outcome",
  "speculation.saved_ms",
  // Triage's fifth part (S2): the read it named likeliest, or none, by its chance's band.
  "triage.first_read",
  // An app connection that never finished, and an app's first read that failed (OLK23): by the
  // app's code, the market and why, never whose.
  "apps.connect_unfinished",
  "apps.first_read_failed",
  // A job's read of their own records and the answer's mode (OWN2, OWN5, OWN11): by source, how
  // it went and how it was reached, rows, calls, full or short and its length. Codes and counts.
  "records.read",
  "records.rows",
  "records.calls",
  // A count's second read of first-time senders (QCN14): moved, kept or unanswered, counts only.
  "records.sender_kinds",
  // Whom a count of who went quiet includes (QCN50 to QCN60): asked, said, chosen, again,
  // standing, no mail connected, or a reading that failed. Codes only.
  "records.quiet_scope",
  "answer.shape",
  "answer.chars",
  // A document a job made, by what its check came to (RSA65): a code, never its words.
  "result.document",
  // A model's sentences read for a file said to be here where none goes (RSA101): a code.
  "answer.file_promise",
  // A composed answer's sentences read on the decision layer, by yes or no (OWN186): a code.
  "answer.composed_read",
  // The parts of a made document cut, by reason, and whether it went made again (RSA102): codes.
  "result.document_cut",
  // Why a made document with a part cut was held whole (RSA102): a code.
  "result.document_hold",
  // Whether an answer said first that it gives fewer than they asked for (RSA108): a code.
  "answer.count_short",
] as const satisfies readonly MetricName[];

const portMetrics: ReadonlySet<string> = new Set(metricNames);

export const servedMetrics: readonly MetricName[] = servedMetricNames.filter(
  (name) => portMetrics.has(name) && !neverServedMetrics.has(name)
);

/** Each name on the port, and whether it has been weighed: served, held back, or neither. */
export function unweighedMetrics() {
  const served: ReadonlySet<string> = new Set(servedMetricNames);
  return metricNames.filter(
    (name) => served.has(name) === neverServedMetrics.has(name)
  );
}

export const servedSpans: readonly SpanName[] = spanNames.filter(
  (name) => !neverServedSpans.has(name)
);

/** The labels `/series` may break a metric down by, each with a list of its own. */
export const seriesDimensions = [
  "market",
  "channel",
  "adapter",
  "model",
  "route",
  "outcome",
  "population",
  "error_tag",
] as const;

/** The span attributes `/spans/*` may break spans down by. */
export const spanDimensions = [
  "market",
  "channel",
  "port",
  "adapter",
  "model",
  "route",
  "work",
  "population",
  "tool_name",
  "effect_class",
  "outcome",
  "error_tag",
  "finish_reason",
] as const;

/** Every code a dimension may hold, or `partial` where only part of the list can be known here. */
interface ClosedList {
  readonly values: ReadonlySet<string>;
  readonly partial: boolean;
}

const collected = new WeakMap<ControlPlane, Map<string, ClosedList>>();

function exact(values: Iterable<string>): ClosedList {
  return { values: new Set(values), partial: false };
}

/**
 * A dimension's list as the writer holds it (`core/telemetry/written-lists.ts`): the span
 * dimension's own list, and every code a metric's label of that name may carry. The reader only
 * ever adds to what the writer lets through, so a code of ours never reads back as content (AL8,
 * 2026-11-30); `tests/telemetry/read-write-lists.test.ts` holds the two to each other.
 */
function written(
  dimension: string,
  span: readonly string[] | undefined
): readonly string[] {
  return [...(span ?? []), ...writtenLabelValues(dimension)];
}

function adaptersOf(plane: ControlPlane) {
  const found = new Set<string>([
    ...Object.keys(plane.adapters),
    ...Object.keys(costs.adapters),
  ]);
  for (const market of Object.keys(plane.markets)) {
    for (const port of portIdSchema.options) {
      for (const { adapter } of chainCandidates(plane, market, port)) {
        found.add(adapter);
      }
    }
    for (const family of decideFamilySchema.options) {
      for (const { adapter } of chainCandidates(
        plane,
        market,
        "llm",
        undefined,
        family
      )) {
        found.add(adapter);
      }
    }
  }
  return found;
}

function modelsOf(plane: ControlPlane) {
  const found = new Set<string>();
  for (const stack of Object.values(plane.stacks)) {
    for (const table of Object.values(stack.llm.routes)) {
      for (const spec of Object.values(table)) found.add(spec.model);
    }
    for (const spec of Object.values(stack.llm.decideModels ?? {})) {
      found.add(spec.model);
    }
  }
  for (const market of Object.values(plane.markets)) {
    for (const table of Object.values(market.overrides.llm?.routes ?? {})) {
      for (const spec of Object.values(table)) {
        if (spec.model !== undefined) found.add(spec.model);
      }
    }
  }
  return found;
}

function toolNamesOf() {
  return new Set(Object.keys(tools));
}

function listsOf(plane: ControlPlane) {
  const held = collected.get(plane);
  if (held) return held;
  const lists = new Map<string, ClosedList>([
    // As the rollups keep them (`closedListsFor`): the markets, the deployment's own work, and
    // what is sent at the door before anyone's market is known; with the API's own two groupings.
    [
      "market",
      exact([
        ...Object.keys(plane.markets),
        "rest",
        "cell",
        "deployment",
        "door",
        ...written("market", undefined),
      ]),
    ],
    [
      "channel",
      exact([
        ...channelIdSchema.options,
        ...written("channel", writtenSpanLists.channel),
      ]),
    ],
    [
      "port",
      exact([
        ...portIdSchema.options,
        ...written("port", writtenSpanLists.port),
      ]),
    ],
    // A model call's route, and on a turn's own spans what triage decided it needs.
    [
      "route",
      exact([
        ...llmRouteSchema.options,
        ...turnRouteSchema.options,
        // The beta-gate round's turn paths: a trap refusal and a spend step-down (IN12).
        ...counterPointRoutes(),
        // And a turn code answered itself: a card, an offer, a reminder (`turnRowRoutes`).
        ...written("route", writtenSpanLists.route),
      ]),
    ],
    [
      "adapter",
      exact([...adaptersOf(plane), ...written("adapter", undefined)]),
    ],
    ["model", { values: modelsOf(plane), partial: true }],
    ["work", exact([...workCodes, ...written("work", writtenSpanLists.work)])],
    [
      "population",
      exact([
        ...populations,
        ...written("population", writtenSpanLists.population),
      ]),
    ],
    ["tool_name", exact(toolNamesOf())],
    [
      "effect_class",
      exact(written("effect_class", writtenSpanLists.effectClass)),
    ],
    // A span's outcomes, and the workspace's own on its points: a command killed at its timeout, a
    // file refused, or a picture shown, made smaller or only named (HX140). Each had counted as
    // suspected content on `/series?by=outcome`, so AL8 paged for a code of ours.
    [
      "outcome",
      exact([
        ...Object.keys(outcomeSet),
        ...computeExecOutcomes,
        ...computeFileOutcomes,
        // The EQ round's codes on its points: a trim's list, a follow-up's outcome (EQ62).
        ...eqPointOutcomes,
        // And the beta-gate round's, each from its name's own list (IN12).
        ...counterPointOutcomes(),
        // And every other name's, as the hub closes them (AL8, 2026-11-30).
        ...written("outcome", writtenSpanLists.outcome),
      ]),
    ],
    // The framework's own spelling, as the meter stores it ("tool-calls"), and the port's.
    [
      "finish_reason",
      exact([
        ...Object.keys(portFinishReasonSet),
        ...written("finish_reason", writtenSpanLists.finishReason),
      ]),
    ],
    ["attempt", exact(Object.keys(attemptSet))],
    ["span_name", exact(spanNames)],
    ["cache", exact(["cold", "warm"])],
    // Why a vendor turned a connector's request away, a closed code (GRL3).
    ["vendor_reason", exact(vendorReasons)],
  ]);
  collected.set(plane, lists);
  return lists;
}

/** How one code fared against its list. */
export type CodeVerdict =
  | { readonly shown: string }
  | { readonly other: true }
  | { readonly hidden: true; readonly canary: boolean };

const statusTag = /^status_[1-5][0-9]{2}$/u;
/**
 * The tags served by name: a code machine's, a closed list of ours (`computeErrorTags`, HX140),
 * and a channel's send stopped by its own time limit or before it (`stoppedTagOf`), so a send that
 * timed out reads as that on a trace and a counter, never as `other` (2026-11-30).
 */
const computeTags: ReadonlySet<string> = new Set([
  ...computeErrorTags,
  channelTimeoutTag,
  channelAbortedTag,
]);

/** Whether a tool name is listed, a prefix entry such as `browser_*` included. */
function toolListed(list: ReadonlySet<string>, value: string) {
  if (list.has(value)) return true;
  for (const entry of list) {
    if (entry.endsWith("*") && value.startsWith(entry.slice(0, -1))) {
      return true;
    }
  }
  return false;
}

/** Whether a dimension has a closed list of its own here. */
export function hasClosedList(
  dimension: string,
  plane: ControlPlane = controlPlane
) {
  return dimension === "error_tag" || listsOf(plane).has(dimension);
}

/** One value of one dimension, against its own list. */
export function checkCode(
  dimension: string,
  value: string | null | undefined,
  plane: ControlPlane = controlPlane
): CodeVerdict | undefined {
  if (value === null || value === undefined) return undefined;
  // What a row with no such label is grouped under is our own word, on every dimension. It had
  // counted as suspected content wherever a name's points carry no market (a runner's machines, a
  // service's resources), so AL8 paged for a missing label.
  if (value === noLabel) return { shown: value };
  if (dimension === "error_tag") {
    return statusTag.test(value) || computeTags.has(value)
      ? { shown: value }
      : { other: true };
  }
  const list = listsOf(plane).get(dimension);
  if (!isTelemetryCode(value)) return { hidden: true, canary: true };
  if (!list) return { hidden: true, canary: true };
  const listed =
    dimension === "tool_name"
      ? toolListed(list.values, value)
      : list.values.has(value);
  if (listed) return { shown: value };
  return list.partial ? { other: true } : { hidden: true, canary: true };
}

/** A tally of what was held back while shaping one answer, for `meta` and the canary. */
export class CodeTally {
  suppressed = 0;
  canary = 0;

  /** The value to show for this code: itself, `other`, or `null`. */
  shown(
    dimension: string,
    value: string | null | undefined,
    plane?: ControlPlane
  ): string | null {
    const verdict = checkCode(dimension, value, plane);
    if (verdict === undefined) return null;
    if ("shown" in verdict) return verdict.shown;
    this.suppressed += 1;
    if ("other" in verdict) return "other";
    if (verdict.canary) this.canary += 1;
    return null;
  }
}
