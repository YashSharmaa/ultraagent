/**
 * Every metric's labels, each on a closed list at the moment it is written (TP-CLOSED-LABELS,
 * telemetry-privacy I8; decisions LA6 to LA8). The workspace's names (`./compute.ts`, HX140), the
 * EQ round's (`./eq.ts`, EQ17) and the beta-gate round's (`./counters.ts`, IN12) close themselves;
 * this closes every other name on the port, so no label is left to the code pattern alone. The
 * pattern lets a one-word message, a file name, an email's local part and a phone number through
 * (`app/ops/api/v1/answers/codes.ts`), so a pattern only pre-filters: a value needs its own list.
 *
 * Each name lists the labels it may carry beside its market and population, and each label is one of:
 * - a list of codes, taken from the enums its emitters already use wherever one exists, so the two
 *   cannot drift apart, and otherwise from the literals they write (`tests/telemetry/
 *   closed-labels.test.ts` reads every emitter's literal values and fails on one off its list);
 * - one of the composition root's own lists (`fromPlane`): a market, a channel, an adapter, a
 *   model, an attestation or a service, which only it can read (OV19);
 * - a form, for what is an id or a count and never a word: a replica's code, a whole number, and
 *   a failure's tag, which is one of our own namespaced codes, a platform's name or a status.
 *
 * The telemetry hub drops a label a name may not carry and a value off its list, and counts each on
 * `telemetry.content_canary`, which pages (AL8); the rollups hold rows to the same lists. Counts,
 * codes and buckets only: never a word, a figure, a name, an address or a person (OV8, OV18).
 */
import { findingCodes, verdicts } from "../dataflow/gate";
import { auditEventTypes } from "../audit/events";
import { ownEntry } from "../control-plane/decide";
import { llmRouteSchema } from "../control-plane/types";
import type { NamedExceptionId } from "../control-plane/types";
import type { HeldWhat, SlotHold } from "../safety/provenance";
import { ladderCodes } from "../browser/ladder";
import { monitorKinds } from "../monitors/model";
import { taskKindSchema } from "../orchestration/kinds";
import { taskStatuses, taskStopReasons } from "../orchestration/task";
import type { PageMediaKind } from "../ports/page-media";
import { screenRoute } from "../ports/content-screen";
import {
  computeErrorTags,
  droppedRecordTypes,
  metricNames,
  refusalStatuses,
  spanNames,
} from "../ports/telemetry";
import type { MetricName } from "../ports/telemetry";
import { runOutcomes } from "../automations/model";
import type { counterPointNames } from "./counters";
import { concludeStages } from "./counters";
import { usStates, unknownCrisisState } from "./crisis";
import { failureCodes } from "./failure-places";
import { populations } from "./population";
import { photoKinds } from "../turn/questions";
import { turnRouteSchema } from "../turn/triage";
import { isPlatformFailureTag } from "./sanitize";
import type { TurnKind } from "./trace";
import { errandKinds } from "../errands/model";
import { steeredOnKinds } from "../judge/verdict";
import { routeMoveReasons } from "./moves";

/** A list only the composition root can read: from the plane, the registry or the routes. */
const planeListNames = [
  "market",
  "channel",
  "adapter",
  "model",
  // The models a judge's run can name: the plane's, or `severalModels` (decision B4Y).
  "judgeModel",
  "attestation",
  "serviceClass",
  // An app a person may connect through the connection service, from the settings' own lists
  // (OLK23): an app's id is the service's code for it, never a word of theirs.
  "app",
] as const;
export type PlaneListName = (typeof planeListNames)[number];

/**
 * A judge's run whose questions more than one model answered, a failover having split it, as its
 * `model` label (ES6 (e)). A code, so it is on the judge's list beside the plane's models: off it,
 * every split run was dropped as a leak and paged AL8 (decision B4Y).
 */
export const severalModels = "mixed";

/** What is an id or a count, closed by its form; never by a list, and never a word. */
const labelForms = ["count", "instance", "errorTag"] as const;
export type LabelForm = (typeof labelForms)[number];

export type LabelClosure =
  | readonly string[]
  | { readonly fromPlane: PlaneListName }
  | { readonly form: LabelForm };

// The codes ------------------------------------------------------------------------------------

/**
 * The first part of a dotted code our own code writes, a port's `PortError` (`llm.unavailable`) or a
 * decision's (`market.waitlist`, or a decline before any market is known, `entry.unproven_sender`).
 * A failure's tag and a denied decision's step are held to these, so `john.smith` or `notes.txt` is
 * not one. An adapter's own codes start with its vendor's name, which core never writes: the
 * composition root passes those namespaces in (`vendorCodeNamespaces` in
 * `compose/observability.ts`, decision B4X). `tests/telemetry/closed-labels.test.ts` fails on a
 * literal code in the source whose first part is on neither list, a decision's reason among them
 * (decision B4Y).
 */
export const codeNamespaces = [
  "adapter",
  "agent_mail",
  "allow",
  "anchor",
  "appointments",
  // The app catalogue's connections (agent/lib/apps/connection).
  "apps",
  "availability",
  "blob",
  "booking",
  "browser",
  "calendar",
  "calls",
  "cell",
  "chain",
  "channel",
  "compliance",
  "compute",
  "config",
  "connector",
  "control_plane",
  "crm",
  "declaration",
  "deployment",
  "document",
  "door",
  "entry",
  "flights",
  "gate",
  // Reaction GIFs' own failures (MCH6).
  "gifs",
  "image",
  "llm",
  "mail",
  "market",
  "media",
  "memory_search",
  "ocr",
  "on_demand",
  "overrides",
  "page_read",
  "parcels",
  "payments",
  "payouts",
  "places",
  "policy",
  "reservations",
  "rides",
  "route",
  "rules",
  "search",
  "simulator",
  // The sign-up page's code by text (SMS2): its senders' own failures.
  "sms_code",
  "spend",
  "stack",
  "stays",
  "store_orders",
  "telemetry",
  "telephony",
  "tickets",
  "toggle",
  "tool",
  "travel",
  "video_link",
  "voice",
  "weather",
] as const;

/**
 * A failure's reason that has no dot: the model route's own (a retry, a failover, a hedge, a
 * chain that ended), the code worker's (`computeErrorTags`), a background job's stop, and
 * `unexpected`, which is what every unknown failure becomes.
 */
const failureReasons = [
  "auth",
  "bad_request",
  "billing",
  "first_output_timeout",
  "model_mismatch",
  "model_not_found",
  "network",
  "no_adapter_bound",
  "no_private_endpoint",
  "no_response",
  "no_routed_endpoint",
  "outside_pin",
  "overloaded",
  "rate_limited",
  "refused",
  "refused_by_policy",
  "sentinel_with_tools_on",
  "server_error",
  "stream_broken",
  "tool_call_with_tools_off",
  "unsupported_input",
  "unreadable",
  "unsupported_setting",
  "vendor_refused",
  "search_found_nothing",
  "aborted",
  "usage_not_reported",
  // A turn that ended without its reply (`settleConversationTurn`'s error code).
  "route_unavailable",
  "turn_failed",
  "outage",
  // A tool call's own end, as the framework settles it, when it did not complete.
  "failed",
  "rejected",
  "interrupted",
  "abandoned",
  // The framework's own error codes, which a turn that failed in it carries.
  "decision_error",
  "http_error",
  "internal",
  "internal_error",
  "invalid_answer",
  "invalid_input",
  "invalid_response",
  "invalid_stream_response",
  "run-expired",
  "session_expired",
  "session_stranded",
  "session_version_unsupported",
  "stream-expired",
  "task_failed",
  "unknown",
  "unsupported_content",
  "unexpected",
  ...computeErrorTags,
] as const;

const closedReasons: ReadonlySet<string> = new Set([
  ...failureReasons,
  ...taskStopReasons,
]);
const namespaces: ReadonlySet<string> = new Set(codeNamespaces);
/** No adapter's namespace: what a caller without the composition root's list holds a tag to. */
const noVendorSpaces: ReadonlySet<string> = new Set();

/** A dotted code of ours: a namespace on the list, then a code in lower case. */
const namespacedCode =
  /^(?<space>[a-z][a-z0-9_]*)\.[a-z0-9][a-z0-9_.-]{0,100}$/u;
/** A refusal's status (`vendor.refusals`, OV12): `status_429`, or any other 4xx. */
const statusTag = /^status_(?:[1-5][0-9]{2}|4xx)$/u;
/** An error class's own name, which `errorTagOf` reports when a failure has no code. */
const errorClassName = /^[A-Z][A-Za-z0-9]{0,60}Error$/u;

/**
 * Whether a failure's tag is one we could have written: our own namespaced code or an adapter's (in
 * `vendorSpaces`, from the composition root), a reason of the model route's, a platform's name or
 * code (`failureTagOf`), a status, or an error class's name.
 */
export function isFailureTag(
  value: string,
  vendorSpaces: ReadonlySet<string> = noVendorSpaces
) {
  if (closedReasons.has(value) || statusTag.test(value)) return true;
  if (isPlatformFailureTag(value) || errorClassName.test(value)) return true;
  const space = namespacedCode.exec(value)?.groups?.space;
  return (
    space !== undefined && (namespaces.has(space) || vendorSpaces.has(space))
  );
}

/** The first part of a code of ours, as `policy.deny`'s `step` counts a denied decision by it. */
const decisionSteps = [...codeNamespaces, "unspecified"] as const;

/** A whole number below a million: a count, a number of steps or seconds, never a phone number. */
const wholeNumber = /^(?:0|[1-9][0-9]{0,5})$/u;
/** A replica's code: its service, then its container's host name (`instanceCodeOf`). */
const instanceCode =
  /^(?:agent|scheduler|web|browser|postgres|ingress)-[a-z0-9][a-z0-9_.-]{0,62}$/u;

/** Whether a value has a form. */
export function hasForm(
  form: LabelForm,
  value: string,
  vendorSpaces?: ReadonlySet<string>
) {
  switch (form) {
    case "count":
      return wholeNumber.test(value);
    case "instance":
      return instanceCode.test(value);
    case "errorTag":
      return isFailureTag(value, vendorSpaces);
    default:
      return false;
  }
}

// The lists ------------------------------------------------------------------------------------

const turnRoutes = turnRouteSchema.options;
const llmRoutes = llmRouteSchema.options;
/** What the meter files a call under: a model route, or the content screen's own (BW25). */
const meteredRoutes = [...llmRoutes, screenRoute] as const;
const taskKinds = taskKindSchema.options;

/** What a turn's row says it was routed as: triage's three, and the turns code answers itself. */
export const turnRowRoutes = [
  ...turnRoutes,
  "card",
  "offer",
  "reminder",
  "none",
] as const;

/** The kinds section 6's targets are read by (`turnKindOf`). */
const turnKinds = [
  "tool_free",
  "one_tool",
  "tools",
  "voice",
] as const satisfies readonly TurnKind[];

/**
 * Every stage a turn's row can hold a time for (`recordStage`, `TurnStages.mark` and the writes of
 * `stages`), each a `turn.stage.duration` point. The closed-labels test reads them from the source.
 */
export const turnStageNames = [
  "webhook",
  "triage_started",
  "triage_race",
  "triage_done",
  "triage_first_done",
  // SP-A: the EQ read's own request landed (decision SPB2). A turn from before has none: unknown.
  "triage_eq_done",
  "glance_started",
  "glance_race",
  "glance_done",
  "burst_started",
  "burst_closed",
  "disclosure",
  "media_ready",
  "files_fetched",
  "files_read",
  "lookup_started",
  "lookup_done",
  // The read first at triage (the speed design's first round, step S2): started past every hold,
  // bar and cap, and landed where the turn's own call takes it (`agent/lib/messaging/read-first.ts`).
  "speculation_started",
  "speculation_landed",
  "dispatched",
  "accepted",
  "danger_settled",
  "typing",
  "reaction",
  "eve_turn_started",
  "eve_model_started",
  "eve_first_text",
  "model_request",
  "model_first_text",
  "model_finished",
  // C1 step 1's shadow mark: a held chat reply's first bubble settled, no word kept (BOB2).
  "first_bubble_settled",
  // The first write of each per-call mark, beside the later one, so a turn with a re-run or a
  // tool step splits by call (BOB5).
  "first_eve_model_started",
  "first_model_request",
  "first_model_first_text",
  "first_model_finished",
  "tool_started",
  "asked",
  "answered",
  "first_delivered",
  "first_bubble_delivered",
  "delivered",
  "status_delivered",
  "reply_completed",
  // When the channel was asked for the reply, so the send splits into our code and its trip (BOB7).
  "send_started",
  "narration_completed",
  "reply_deferred",
  "narration_deferred",
  "window_end",
  "settled",
] as const;

/**
 * A span's `stage` attribute: a turn's stage spans (`stageSpansOf`), the channel's own events, a
 * judged claim's code, a model call's attempt, and the few spans that name a step of their own.
 */
export const spanStageNames = [
  "decide",
  "race",
  "window",
  "first_bubble",
  "burst",
  "send",
  "first",
  "sentinel",
  "rerun",
  "retry",
  "hedge",
  // A read done ahead's first try (SXS2-S1-2), as a model call's attempt would carry it.
  "speculative",
  "output_guard",
  "folded",
  "burst_without_turn",
  // The code a connect page's button carried into the bot's own app, its turn run beside the
  // finish's answer (`POST /app/finish-connect`, decisions SXSY4-3 and SXSY4-6).
  "app_finish",
  "ignored",
  "declined",
  "admitted",
  "claimed_elsewhere",
  "partial",
  "off",
  "supported",
  "unsupported",
  "unverified",
  "message.in",
  "message.edited",
  "reaction.in",
  "group.message",
  "group.joined",
  "group.left",
  "group.members",
  "group.tap",
  "poll.update",
  "choice.in",
  "opt_out",
  "onbehalf.connection",
  "onbehalf.message",
  "onbehalf.deleted",
  "peer.bot",
  "typing.in",
  "read.in",
  "delivery",
  "identity.changed",
  "line.health",
  "generation.stopped",
  "window.closing",
  "policy.changed",
  "dom",
  "ax",
  "screenshot",
  // A background job's span names its kind (`job.background`).
  ...taskKindSchema.options,
  // A browser step's press, by the rungs it climbed (`ladderCode`), or none.
  "none",
  ...ladderCodes,
  // The last stage a worker's conclusion reached (`task.conclude`, RSA23, RSA66).
  ...concludeStages,
] as const;

/** How a model call ended, as the framework's providers say it (`finishReason.unified`). */
export const finishReasons = [
  "stop",
  "length",
  "content-filter",
  "tool-calls",
  "error",
  "interrupted",
  "other",
  "unknown",
] as const;

/** What a page's own markup says it is (`PageMediaKind`). A record, so none can be missed. */
const pageMediaKindSet: Readonly<Record<PageMediaKind, true>> = {
  product: true,
  hotel: true,
  place: true,
  page: true,
};

/**
 * The plane's named exceptions (`exception.use`'s `id`). Each must be one, and every one a market
 * names must be here (`tests/telemetry/closed-labels.test.ts`).
 */
export const namedExceptions = [
  "channel-platform",
  "public-web",
  "user-connector",
  "abuse-carveout",
  "open-retention",
  "chosen-seller",
  "founders-test",
] as const satisfies readonly NamedExceptionId[];

/** The taint gate that raised an approval, or `none` for a tool's own question (EV7). */
const approvalGates = [
  "fetch",
  "memory",
  "browser",
  "slots",
  "steps",
  "none",
] as const;
/** Why the online step check decided as it did (`checkBeforeStep`'s reason; VR, WVR3). */
const stepCheckReasons = [
  "not_costly",
  "reading_proceeds",
  "reading_unsure",
  "reading_wrong",
  "no_reading",
  "repeat_after_fault",
  "loop",
  "commit_without_yes",
  "tool_fault",
  "unknown_effect",
] as const;
/** A slot a call's argument fills, and the intent a press carries (`SlotHold`'s `slot`). */
const holdSlots = [
  "recipient",
  "payee",
  "amount",
  "url",
  "date",
  "id",
  "words",
  "intent",
] as const;
/**
 * Why a value was held: where it came from (`SlotHold`'s `from`), or what it is (`HeldWhat`,
 * which holds every kind a saved line's finding can be, so a memory's hold is one too). Keyed by
 * those types, so a new source or kind fails to compile here, not as an AL8 page: `instruction`
 * and `money` were missing, and the hub dropped them as leaks (decision B4X).
 */
const heldWhy = {
  forward: "forward",
  voice: "voice",
  read: "read",
  unknown: "unknown",
  sender: "sender",
  address: "address",
  link: "link",
  number: "number",
  time: "time",
  date: "date",
  name: "name",
  words: "words",
  instruction: "instruction",
  money: "money",
  hidden: "hidden",
  amount: "amount",
  item: "item",
  action: "action",
} as const satisfies {
  readonly [Why in NonNullable<SlotHold["from"]> | HeldWhat]: Why;
};
const holdWhys: readonly (typeof heldWhy)[keyof typeof heldWhy][] =
  Object.values(heldWhy);
/**
 * Why a gate held a call, one closed code (EV7's `hold`): a slot's first hold, as its slot and why;
 * what a memory carried, or a removal or a sentence that was not theirs; an address's host or what
 * it carried; a site; and `none` where no gate held it.
 */
const holdReasons = [
  ...holdSlots.flatMap((slot) => holdWhys.map((why) => `${slot}_${why}`)),
  ...holdWhys,
  "remove",
  "sentence",
  "host",
  "carrying",
  "site",
  "none",
  // The data-flow gate's own holds, by its first finding's code (field round 2's verify, F2Y8).
  ...[...findingCodes, "unknown"].flatMap((code) => [
    `dataflow_${code}`,
    `dataflow_refuse_${code}`,
  ]),
  // The judge could not be read where it enforces, so the call asks (F2, C3B2).
  "dataflow_error",
  // The online step check's holds, by its reason (WVR3).
  ...stepCheckReasons.map((reason) => `step_${reason}`),
] as const;

/** The device a portal visit came from. */
const devices = ["other", "ios", "android", "mac", "windows", "linux"] as const;
/** Where a portal visit stands. */
const portalStates = [
  "waitlist",
  "held",
  "denied",
  "open",
  "invalid",
  "full",
  "invite_only",
  "invite_used",
  "invite_expired",
  "invite_revoked",
  "invite_wrong_market",
  // A number the sign-up form put on the waitlist with its email (OBW2).
  "joined",
  // A number proved by the code by text, given its chat link (SMS1).
  "proved",
] as const;

/** What an errand's control did: its action, or its action that could not be done. */
const errandActions = [
  "show",
  "pause",
  "resume",
  "cancel",
  "keep_going",
] as const;
const errandOutcomes = [
  ...errandActions,
  ...errandActions.map((action) => `${action}_not`),
  "status",
] as const;

/** Why a reading of a watch, or of an automation's page, came to nothing. */
const unreadableReasons = [
  "currency",
  "currency_changed",
  "incomplete",
  "no_event",
  "no_fares",
  "no_price",
  "no_times",
  "no_weather",
  "not_results",
  "fare_not_results",
  "read_failed",
  "wrong_route",
  "mismatch",
  "code_exit_nonzero",
  "code_figure_held",
  "code_figure_missing",
  "code_no_figure",
] as const;

/** A judged claim's verdict, and a judged job's (`judge.verdict`'s `id`). */
const judgeVerdicts = [
  "partial",
  "off",
  "unverified",
  "unsupported",
  "supported",
] as const;

/** What the retention job ends, by class (`retention.purged_rows`, `retention.overdue_rows`). */
const retentionClasses = [
  "audit",
  "audit_details",
  "subject_keys",
  "spans",
  "delivered_messages",
  "message_sources",
  "metric_points",
  "metric_rollups",
  "legal_counters",
  "cost_ledger",
  "decisions",
  "checkpoints",
  "attachments",
  "code_recipes",
  "consent",
  "export_links",
  "made_files",
  "memory",
  "memory_ended",
  "messages",
  "queued_jobs",
  "receipts",
  "reminder_words",
  "rights_requests",
  "screenshots",
  "session_runs",
  "statutory_hold",
  "statutory_hold_sealed",
  "turns",
  "usage_days",
  "web_grants",
  "work",
] as const;

/** Every name on the port, for the two counters that say which name a dropped value was on. */
const telemetryNames = [...spanNames, ...metricNames, "rollup", "api"] as const;

// The names ------------------------------------------------------------------------------------

/** A name another family closes: the workspace's, the EQ round's, the beta-gate round's. */
type ClosedElsewhere =
  | `compute.${string}`
  | `workspace.${string}`
  | `eq.${string}`
  | (typeof counterPointNames)[number];

/** Every other name on the port. Each must be listed below, so none is open by default. */
type OpenMetricName = Exclude<MetricName, ClosedElsewhere>;

type Closure = Readonly<Record<string, LabelClosure>>;

const market = { fromPlane: "market" } as const;
const channel = { fromPlane: "channel" } as const;
const adapter = { fromPlane: "adapter" } as const;
const model = { fromPlane: "model" } as const;
const judgeModel = { fromPlane: "judgeModel" } as const;
const errorTag = { form: "errorTag" } as const;
const app = { fromPlane: "app" } as const;

/** What a turn's own points carry (`turnMetricsOf`). */
const turnLabels = { channel, route: turnRowRoutes } as const;
/** A model call's cost and tokens (`compose/metering.ts`). */
const callLabels = { adapter, model, route: meteredRoutes } as const;
/** A replica's sample (`compose/resources.ts`). */
const replica = {
  class: { fromPlane: "serviceClass" },
  instance: { form: "instance" },
} as const;
/** The live view's points (plan 3.16): market, channel, surface and outcome only. */
const live = { channel } as const;

const pointClosures = {
  "turn.stage.duration": { ...turnLabels, stage: turnStageNames },
  "turn.ttft": { ...turnLabels, kind: turnKinds },
  "turn.delivered": { ...turnLabels, kind: turnKinds },
  "turn.delivered_beside_tools": { ...turnLabels, kind: turnKinds },
  "presence.latency": turnLabels,
  "reaction.latency": turnLabels,
  "job.silence_seconds": { kind: taskKinds },
  "task.started": { kind: taskKinds },
  "task.ended": {
    kind: taskKinds,
    outcome: taskStatuses,
    id: [...taskStopReasons, ...judgeVerdicts],
  },
  "task.wall_ms": { kind: taskKinds, outcome: taskStatuses },
  "task.resume": { outcome: ["resumed", "pressed", "tried"] },
  "judge.verdict": {
    outcome: ["retry", "honest", "deliver"],
    id: judgeVerdicts,
    model: judgeModel,
  },
  "judge.claim": {
    outcome: [
      "blocked",
      "unchecked",
      "silent",
      "supported",
      "contradicted",
      "hedged",
    ],
    id: [
      "late",
      "unsure",
      "steered",
      "invented_evidence",
      "unseen_address",
      // A quote nothing it rests on holds, and a source named that said no such thing (AZ1).
      "unread_quote",
      "misattributed",
      "no_receipt",
      "wrong_receipt",
      "aggregate",
      // A total asked about because a confirmed figure of the job backed it (OC-1).
      "computed",
      // A line our code wrote for a row of their records, standing with no model (OWN3).
      "records",
    ],
    model: judgeModel,
    // Which check steered a claim out (OWN11).
    by: ["list", "screen", "model", "unread"],
    // The kind of evidence that check flagged (RSA12): an evidence kind, our own made document, or
    // several.
    kind: steeredOnKinds,
  },
  "judge.latency": {},
  // The exit check (RSA81): `held` where a piece the steering explained was left out or held what
  // it was in; `id` is where the pieces were going. `again` where a run that came to no verdict
  // was asked once more (TKA1).
  "judge.exit": {
    outcome: ["held", "kept", "again"],
    id: [
      "worker",
      "document",
      "routine",
      "ask",
      // RSA85: a finding's title and note, a card's heading, a code job's file and page.
      "findings",
      "card",
      "code_file",
      "code_page",
    ],
  },
  // The steering verdicts of a job's outside reads (RSA85): how many questions, and whether a read
  // was flagged, one had no verdict, or every one was clean.
  "judge.steering": {
    outcome: ["flagged", "unread", "clean"],
  },
  "judge.chat_check": {
    outcome: [
      "passed",
      "does_not_answer",
      "claims_undone_action",
      "contradicts_them",
      // A name nobody gave, held for a rerun (QW5).
      "names_unsaid",
      "unchecked",
    ],
    // A verdict reached while the reply was still being written (F66, decision CNV4).
    early: ["1"],
  },
  "judge.chat_latency": { early: ["1"] },
  "judge.compaction_check": { outcome: ["kept", "lost"] },
  "model.tokens": {
    ...callLabels,
    kind: ["input", "cached", "output", "reasoning"],
  },
  "model.cache_hit_ratio": callLabels,
  "model.retries": { adapter, model, error_tag: errorTag },
  "model.errors": {
    adapter,
    model,
    error_tag: errorTag,
    outcome: ["traced", "untraced"],
  },
  "model.fallbacks": { adapter, model, error_tag: errorTag },
  // Off which adapter a route moved, the adapter that answered and the fixed reason (BM4).
  "model.route_moved": {
    route: llmRoutes,
    adapter,
    result: adapter,
    kind: routeMoveReasons,
  },
  "cost.spend_micros": callLabels,
  "cost.unknown_count": callLabels,
  "cost.ceiling_hits": {},
  "abuse.guard": {
    kind: ["rate", "cool_off", "loop", "not_a_request", "instructions"],
    state: ["shorter", "normal", "cool_off"],
    outcome: ["fixed", "model"],
  },
  "channel.outcome": {
    channel,
    adapter,
    // `sent`, `said` (gone already) and `retry`: the nudge before a call's looks, kind `precall` (PCN10).
    outcome: [
      "blocked",
      "skipped",
      "native",
      "degraded",
      "hold",
      "drop",
      "sent",
      "said",
      "retry",
    ],
    kind: ["proactive", "precall"],
    id: [
      "busy",
      "crisis",
      "minor",
      "withdrawn",
      "proactive_off",
      "no_consent",
      "promotional_off",
      "channel_refuses",
      "quiet_hours",
      "daily_cap",
      "channel_budget",
      // A line held while a channel's service window is shut, for the person's next message (RBC6).
      "window",
    ],
  },
  "channel.line_health": {
    channel,
    state: ["flagged", "healthy", "at_risk", "critical"],
  },
  "channel.opt_out_received": { channel, kind: ["proactive"] },
  "channel.opt_out_latency": { channel, kind: ["proactive"] },
  "approval.rate": {
    result: [
      "accepted",
      "declined",
      "expired",
      "withdrawn",
      "abandoned",
      "interrupted",
    ],
    gate: approvalGates,
    hold: holdReasons,
  },
  "approval.latency": {
    result: [
      "accepted",
      "declined",
      "expired",
      "withdrawn",
      "abandoned",
      "interrupted",
    ],
  },
  "policy.deny": { step: decisionSteps },
  "exception.use": { id: namedExceptions },
  "taint.blocks": { id: ["memory", "slots", "browser", "fetch"] },
  "dataflow.finding": {
    mode: ["enforce", "shadow"],
    code: findingCodes,
    verdict: verdicts,
    slot: [
      "recipient",
      "payee",
      "amount",
      "url",
      "date",
      "id",
      "words",
      "intent",
    ],
  },
  "research.fetch": {
    outcome: ["refused", "read"],
    kind: [
      "not_listed",
      "near_listed",
      "unknown_ref",
      "ambiguous_ref",
      "no_task",
      "address",
      "ref",
    ],
  },
  // A plan's outcome (SXSY2-1, SXSY2-12, SXSY2-15, SXSY2-16): it stood, none named, the planner
  // unread, the check read it left something out, its options pictured, or the check unread; or a
  // Start took up the plan it was shown.
  "research.plan": {
    outcome: [
      "grid",
      "none",
      "unread",
      "left_out",
      "pictured",
      "unchecked",
      "bound",
    ],
  },
  "research.scope": { outcome: ["asked", "said", "lately", "failed"] },
  // Whom a count of who went quiet includes (QCN50 to QCN53): asked, said in their words, chosen
  // by their answer, the first choice while the question stands, or a reading that failed.
  "records.quiet_scope": {
    outcome: [
      "asked",
      "said",
      "chosen",
      // A second answer of the choice a job started on, which starts nothing (QCN58).
      "again",
      "standing",
      // A quiet ask with no mail connected: the connect step first (QCN60).
      "no_mail",
      "failed",
    ],
  },
  "research.pick": { outcome: ["picked", "none", "failed"] },
  // Another message of theirs on a job's made thing (SXS2-P1-6): where it was, and on what.
  "made.other_turn": {
    where: ["asked", "body"],
    kind: ["findings", "page", "document", "proof"],
  },
  // A shop's page the reader was turned away from, tried in a real browser (SXSY3-1, SXSY3-2):
  // `kind` which try, ours; `outcome` what that try came to: `paced` our own
  // pacing, `slowed` the site's own 429 to the browser, `sign_in` a sign-in wall, `stopped` a hop
  // the plain reader would not follow, `over_bound` the job's bound (the SXSY3-14 cold check).
  "shop.page_read": {
    kind: ["own"],
    outcome: [
      "read",
      "check",
      "refused",
      "legal",
      "paced",
      "slowed",
      "sign_in",
      "stopped",
      "none",
      "over_bound",
    ],
  },
  // Any job's public page opened once more in our own browser (SXSY3-14 to SXSY3-18): `kind` why,
  // `outcome` what the open came to, or `over_bound` where the job's bound held it back.
  "page.browser_open": {
    kind: ["turned_away", "robot_check", "rate_limited", "empty"],
    outcome: [
      "read",
      "check",
      "challenge",
      "refused",
      "legal",
      "paced",
      "slowed",
      "sign_in",
      "stopped",
      "timed_out",
      "none",
      "over_bound",
    ],
  },
  "commerce.fine_print": {
    outcome: ["none", "refused", "conflict", "unverified", "consistent"],
    kind: ["product", "checkout"],
  },
  "cards.sent": {
    kind: [
      "proof",
      "album",
      "guide",
      "options",
      "link",
      "photo",
      "milestone",
      "screen_shown",
      "page_shown",
    ],
    // `no_kind`: a side by side with no `compared.kind`, so no card was owed (CBK19). `off_pick`:
    // an option's photo held because the answer picks another (PCM1), counted once a photo
    // (PCM15). `pick_unread`: every own photo held because the pick could not be read at all, so
    // nothing was picked against it (PCM15). `held_working`: a picture of where the browser is,
    // neither taken nor sent while a job in no booking flow works (PCM5), once a page.
    outcome: [
      "kept",
      "not_sent",
      "sent",
      "no_kind",
      "off_pick",
      "pick_unread",
      "held_working",
    ],
  },
  "voice.reply": {
    channel,
    trigger: ["asked", "always", "voice_in"],
    outcome: [
      "failed",
      "landed",
      "already",
      "nothing_to_say",
      "asked_something",
      "held_back",
      "no_bubble",
    ],
  },
  "monitor.check": {
    outcome: [
      "unreadable",
      "held",
      "ended",
      "stopped",
      "skipped",
      "quiet",
      "fired",
      "deferred",
      "alerted",
    ],
    kind: monitorKinds,
    id: unreadableReasons,
  },
  "automation.run": {
    outcome: runOutcomes,
    kind: ["code", "none", "page", "price", "slot", "fare", "weather"],
    id: unreadableReasons,
  },
  "automation.step": { outcome: ["asked", "done"], kind: ["calendar"] },
  // A sweep's tally by run outcome, and the code recipes' own sweep (`recipe-sweep.ts`).
  "automation.sweep": {
    outcome: [...runOutcomes, "waiting", "failed", "code"],
  },
  "automation.recap": { outcome: ["sent"] },
  "trip.made": {
    kind: ["file", "mail", "forward"],
    outcome: ["unread", "past", "existing", "made"],
  },
  "trip.said": {
    kind: [
      "expense",
      "expenses",
      "workbook",
      "tap",
      "group",
      "checkin",
      "faster",
      "page",
      "stopped",
      "trip",
      "leave_by",
      "ended",
    ],
    outcome: [
      "kept",
      "sent",
      "refused",
      "started",
      "held",
      "hourly",
      "workbook",
      "faster",
      "expenses",
      "takeOffer",
      "declineOffer",
      "groupShow",
      "groupHide",
      "notExpense",
      "posted",
      "pinned",
    ],
  },
  "trip.status": {
    kind: [
      "unreadable",
      "scheduled",
      "cancelled",
      "landed",
      "on_time",
      "delayed",
      "boarding",
      "departed",
      "diverted",
    ],
    outcome: ["failed", "read"],
  },
  "offer.taken": {
    kind: ["tool", "flight", "keep_going", "checkout", "restart", "chain"],
    id: [
      "help",
      "watch",
      "failure",
      "voice",
      "forward",
      "card",
      "turn",
      "automation",
    ],
  },
  "offer.kept": {
    kind: [
      "help",
      "watch",
      "failure",
      "voice",
      "forward",
      "card",
      "turn",
      "automation",
    ],
    id: ["tool", "flight", "keep_going", "checkout", "restart", "chain"],
  },
  "errand.control": {
    kind: [...errandKinds, "status"],
    outcome: errandOutcomes,
  },
  "chain.planned": {
    kind: ["budget", "plain"],
    // How many steps the plan has: one to `mostChainSteps`.
    id: ["1", "2", "3", "4", "5", "6", "7", "8"],
  },
  "chain.started": {},
  "chain.ended": {
    outcome: ["failed", "done", "cancelled"],
    id: ["refused", "failed", "lapsed", "expired", "declined", "finished"],
  },
  "chain.hit": {
    kind: [
      "page",
      "filed",
      "calendar",
      "reply",
      "price",
      "slot",
      "place",
      "chase",
      "fare",
    ],
  },
  // How long a deck took to read, in whole seconds.
  "deal_flow.deck": { kind: ["failed", "read"], id: { form: "count" } },
  "offer.pass": {
    kind: ["flight", "checkout"],
    outcome: [
      "other_site",
      "price",
      "account",
      "covered",
      "card_page",
      "pays",
      "not_a_step",
      "not_named",
      // A paid add-on (a protection plan, a warranty) is never covered, always asked (CO-6).
      "add_on",
      // The content screen held the session, so no standing yes covered the press (WGD5).
      "screen_hold",
      // W28 (K9): a direct ask's page showed a total over its cap, or one not held to it.
      "over_cap",
    ],
  },
  "living.sent": {
    kind: ["board", "screen", "work", "trip", "job", "checklist", "automation"],
    channel,
    outcome: ["sent", "moved"],
  },
  "living.edited": {
    kind: ["board", "screen", "work", "trip", "job", "checklist", "automation"],
    channel,
    outcome: ["clock", "changed"],
  },
  "action_card.sent": {
    kind: [...photoKinds, ...Object.keys(pageMediaKindSet), "voice_list"],
    id: ["share", "forward", "photo", "voice"],
  },
  "action_card.tap": {
    kind: ["words", "calendar", "job", "draft", "remind"],
    id: ["share", "voice", "forward", "photo"],
  },
  "money.card": { outcome: ["sent"] },
  "money.kept": {
    kind: ["bill", "received", "spent", "price_change"],
    id: ["filed", "forward", "photo", "invoice", "their_words", "statement"],
    outcome: ["again", "new"],
  },
  "money.tap": {
    kind: [
      "stop",
      "cancel",
      "send",
      "chase",
      "paid",
      "pay",
      "not_mine",
      "later",
    ],
  },
  "money.invoice": {
    kind: ["none", "gst-india", "gst-australia"],
    outcome: [
      "rate_not_a_slab",
      "seller_tax_id_invalid",
      "client_tax_id_invalid",
      "no_lines",
      "amount_too_large",
      "failed",
      "unread",
      "made",
    ],
  },
  // `file_gone`: their yes was to the mail with its invoice PDF, which could not be read back,
  // so nothing went (F93, CWK8).
  "money.chaser": { outcome: ["sent", "shown", "file_gone"] },
  "money.cancel": { outcome: ["started", "done", "failed", "asked"] },
  "board.drawn": {
    channel,
    trigger: ["asked", "auto", "morning"],
    outcome: ["refused", "busy", "waiting", "sent", "unchanged", "edited"],
  },
  "reaction.shortcut": { channel, kind: ["watch", "stop", "remind", "undo"] },
  "thinking.stopped": { channel, outcome: ["turn", "with_job"] },
  "send.held": {
    kind: ["message", "mail"],
    outcome: ["undone", "sent", "failed"],
  },
  // A turn's reply a process died sending, settled by the sweep (DL-1): told, or why not.
  "send.stuck_settled": {
    channel,
    outcome: ["told", "later_reply", "old", "stopped", "unread", "no_one"],
  },
  "topic.opened": { channel, outcome: ["kept", "no_errand"] },
  "line_frame.outcome": {
    outcome: [
      "built",
      "reused",
      "remembered_refusal",
      "not_framed",
      "refused_shape",
      "refused_meaning",
      "failed",
    ],
  },
  "portal.view": { kind: devices },
  "portal.gate": { kind: devices, state: portalStates },
  "portal.tap": { kind: devices, state: portalStates },
  // A form a field short, or the waitlist's box not ticked (OBW1, OBW2), beside the gate's own.
  "portal.start_refused": {
    state: ["held", "denied", "missing", "needs_consent"],
  },
  "portal.proof": {
    channel,
    outcome: ["declined", "waitlisted", "bound"],
    kind: devices,
    state: ["unknown", "30s", "60s", "slower"],
  },
  "portal.expired": {},
  // The code by text (SMS1, SMS5): what each send and each typed code came to, never the number.
  "portal.code": {
    state: [
      "sent",
      "wait",
      "no_text",
      "missing",
      "needs_consent",
      "held",
      "denied",
      "expired",
      "busy",
    ],
    // Why a code sender would not send, where it said: `setup` is the founders' one switch on the
    // vendor's side (SMS3), never anything about the number.
    reason: ["number", "setup", "vendor"],
  },
  "portal.verify": {
    state: [
      "open",
      "joined",
      "wrong",
      "locked",
      "gone",
      "needs_consent",
      "held",
      "denied",
      "expired",
      "busy",
    ],
  },
  // A country's hour of codes past its ceiling, so the page went on without one (SMS5).
  "portal.code_capped": {},
  // A lead joined or left the public waitlist, or its write failed (JWL11); or a post was refused,
  // as not reading (`invalid`) or past the door's limits (`limited`), counted inside an hourly
  // allowance (WLA12).
  "waitlist.lead": {
    result: ["joined", "left", "failed", "invalid", "limited"],
  },
  // A lead's welcome note went, failed, was a day late, waited for the day's room (WLM4), or was
  // cleared as a second to one address within a day (WLM8).
  "waitlist.welcome": {
    result: ["sent", "failed", "late", "held", "repeat", "blocked"],
  },
  // A lead's invite went, failed, or waited for the day's room (WLM31), or was mailed nothing for a
  // lead or a domain blocked since it was made (WLA10).
  "waitlist.invite": { result: ["sent", "failed", "held", "blocked"] },
  "get_to_know.asked": { kind: ["name", "email"] },
  // Where a planted line was taken out of what was read, and who was reading (EV7's `mode`).
  "injection.flagged": {
    surface: ["page", "search", "connector"],
    mode: ["turn", "worker", "scheduled", "browser"],
  },
  "output_guard.hits": {},
  "reply.totals": { outcome: ["readded", "kept", "unread"] },
  "card.guard_hit": {
    surface: ["output", "burst", "inbound", "inbound_code", "inbound_pieces"],
  },
  "telemetry.unknown_attribute": { type: telemetryNames },
  "telemetry.content_canary": { type: telemetryNames },
  "disclosure.sent": { channel, trigger: ["first", "daily", "reminder"] },
  "crisis.referral": { state: [...usStates, unknownCrisisState] },
  "age.attempt": {
    method: ["self_declare", "estimate", "verify", "signal", "attested"],
    result: ["adult", "minor", "corrected"],
  },
  "age.success": {
    method: ["self_declare", "estimate", "verify", "signal", "attested"],
  },
  "age.reversed": {},
  "age.circumvention": {},
  "rights.open": { kind: ["consent", "know", "did", "export", "erase"] },
  "rights.age_days": { kind: ["consent", "know", "did", "export", "erase"] },
  "erasure.duration": {},
  "export.duration": {},
  "audit.write_failures": {
    type: [...auditEventTypes, "cost", "delivery"],
    error_tag: errorTag,
    kind: ["refused", "unrecorded"],
  },
  "audit.gap_count": { type: [...auditEventTypes, "cost", "delivery"] },
  "audit.checkpoint_age_seconds": { outcome: ["anchored", "unanchored"] },
  "audit.verify_failures": {},
  "retention.purged_rows": { class: retentionClasses },
  "retention.overdue_rows": { class: retentionClasses },
  "vendor.errors": { adapter, error_tag: errorTag },
  "attestation.days_left": { id: { fromPlane: "attestation" } },
  "declaration.review_days_left": { adapter },
  "live.open_ms": {
    ...live,
    stage: ["link_sent", "opened", "watching", "view"],
    surface: ["web", "mini_app"],
  },
  "live.first_frame_ms": live,
  "live.frame_rtt_ms": live,
  "live.fps": live,
  "live.bytes": live,
  "live.reconnects": live,
  "live.outcome": {
    ...live,
    outcome: [
      "taken",
      "handed_back",
      "gone",
      "cancelled",
      "expired",
      "abandoned",
      "finished_by_person",
    ],
  },
  "resource.cpu_seconds": replica,
  "resource.memory_bytes": replica,
  "resource.memory_limit_bytes": replica,
  "resource.oom_kills": replica,
  "resource.restarts": { ...replica, kind: ["crash", "memory", "clean"] },
  "resource.heap_bytes": replica,
  "resource.event_loop_p99_ms": replica,
  "network.bytes": { ...replica, kind: ["rx", "tx"] },
  "db.bytes": {
    class: [
      "ledger",
      "telemetry",
      "cost",
      "usage",
      "messages",
      "workflow",
      "other",
    ],
  },
  // A connection's state in `pg_stat_activity`, with every run of non-letters an underscore.
  "db.connections": {
    state: [
      "active",
      "idle",
      "idle_in_transaction",
      "idle_in_transaction_aborted_",
      "fastpath_function_call",
      "disabled",
      "unknown",
    ],
  },
  "db.cache_hit_ratio": {},
  "db.deadlocks": {},
  "queue.due": {},
  "queue.oldest_seconds": {},
  "host.disk_free_bytes": {},
  "host.disk_free_share": {},
  "browser.open": {},
  "browser.memory_bytes": { kind: ["total", "largest"] },
  "browser.kills": { kind: ["memory", "cpu", "orphan"] },
  "load.turns_in_flight": {},
  "load.tasks_running": { kind: taskKinds },
  "load.browsers_open": {},
  "turn.inbound": {
    channel,
    kind: ["file", "text", "voice", "reaction", "tap", "photo"],
  },
  "telemetry.dropped": { type: droppedRecordTypes },
  "telemetry.export_failed": { adapter },
  "telemetry.rollup_drift": { type: ["points", "cost", "spans"] },
  "vendor.refusals": {
    adapter,
    error_tag: [
      ...refusalStatuses.map((status) => `status_${String(status)}`),
      "status_4xx",
    ],
  },
  "ops.failure": { type: [...failureCodes], error_tag: errorTag },
  // A connection that never finished, and a first read that failed (OLK23): which app, and why.
  "apps.connect_unfinished": { app },
  "apps.first_read_failed": { app, outcome: ["not_connected", "refused"] },
  "price.review_days_left": { adapter },
  "steps.check": {
    outcome: ["proceed", "ask", "stop"],
    kind: stepCheckReasons,
  },
  "steps.check_ms": { outcome: ["proceed", "ask", "stop"] },
  // Memory search and local OCR (MS, WMS5 and WMS9): a recall by what it gave the turn, a write's
  // indexing by what the supersede check did, and a picture's reading by mode and outcome.
  "memory.recall_ms": { outcome: ["ranked", "none", "fallback", "off"] },
  "memory.vectors": { outcome: ["synced", "ended", "folded"] },
  "ocr.read_ms": { kind: ["text", "table"], outcome: ["ok", "failed"] },
  "fields.read": {
    kind: ["date", "time", "party_size", "venue"],
    outcome: ["act", "ask", "hand_off"],
  },
} as const satisfies Readonly<Record<OpenMetricName, Closure>>;

/** What every point keeps beside its own labels: its population, and its market from the plane. */
const everyPoint = { population: populations, market } as const;

/** Whether a name is closed here: every name on the port that no other family closes. */
export function isClosedHere(metric: string) {
  return Object.hasOwn(pointClosures, metric);
}

/**
 * A label's closure on a name closed here: its list, the plane's list it names, or its form. An
 * empty list for a label the name never carries. Undefined for a name another family closes.
 */
export function labelClosureOf(
  metric: string,
  label: string
): LabelClosure | undefined {
  const own = ownEntry<Closure>(pointClosures, metric);
  if (own === undefined) return undefined;
  return (
    ownEntry<LabelClosure>(own, label) ??
    ownEntry<LabelClosure>(everyPoint, label) ??
    []
  );
}
