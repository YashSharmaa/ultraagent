/**
 * The beta-gate round's counters, closed (decisions IN12 to IN15). Every name a BG-1 to BG-4 row reads is here, landed at once, so a later
 * builder emits a name and never adds one. Counts, durations, codes and buckets only: never a word,
 * a figure, a name, an address, a host or a person (OV8, OV18).
 *
 * - **Points**, for what our own code did: each name with the labels it may carry beside its market
 *   and population, and every value on a list. The telemetry hub drops a label a name may not carry
 *   and a value off its list, and counts each (`telemetry.unknown_attribute`,
 *   `telemetry.content_canary`), as it does for the workspace's and the EQ round's names. The
 *   rollups and the operator API read the same lists. A market, a channel and an adapter are the
 *   plane's own codes, checked against the plane's lists at the rollup.
 * - **Day counts**, for anything whose code would come from what someone said: a health fact
 *   behind a merge refusal, the capture funnel, the consent question. Those are listed here so their
 *   codes are closed too, and they never go out as points: the hub keeps nothing of a point under a
 *   day-count-only name. They belong in a day count, a day, a market, a code and a number, in the
 *   shape of `eq_day_counts` (EQ62).
 * - **Span attributes** this round adds: what a model call carried (CX-COUNT) and the length bucket
 *   of what a page read gave the model (BA-COUNTS). A fingerprint of the tool list is 8 hex and
 *   lives on the `model.call` span only, never on a point (context review, rank 2).
 *
 * Who emits each name is in its comment. A name nobody emits yet costs nothing.
 */
import { z } from "zod";
import { llmRouteSchema } from "../control-plane/types";
import { ownEntry } from "../control-plane/decide";
import { artifactSetPattern } from "../control-plane/registry/types";
import { taskKindSchema } from "../orchestration/kinds";
import {
  registrableDomainPattern,
  stepFollows,
  stepFrameKinds,
  toolStopReasons,
} from "../browser/step-records";
import { seeChannels } from "../ports/browser-page";
import { screenRoute } from "../ports/content-screen";
import { jobEndings, taskStatuses } from "../orchestration/task";
import {
  secondLookBearings,
  secondLookParks,
  secondLookSkips,
  secondLookStops,
} from "../orchestration/second-look";
import { errandReplyKinds, monitorKinds } from "../monitors/model";
import { escalationRungIds } from "../control-plane/escalation";
import { linkOfferOutcomes } from "../identity/offer-codes";
import {
  heldBands,
  heldCategories,
  heldCopies,
} from "../content-screen/screen";
import { mailConsumers } from "../ports/common";
import { mailPushRefusals } from "../ports/mail";
import {
  countedDropReasons,
  heldStoreKinds,
  readCacheOutcomes,
  chanceBands,
  firstReadNamed,
  speculationOutcomes,
  speculationRefusals,
} from "../speed/speculation/counts";
import {
  speculationKindNames,
  speculationTriggers,
} from "../speed/speculation/kinds";
import { feedbackAreas } from "../feedback/scrub";
import type {
  MetricLabelName,
  MetricLabels,
  SpanAttributes,
} from "../ports/telemetry";
import type { ReactionSkip } from "../turn/triage";
import { populations } from "./population";
import type { TurnKind } from "./trace";
import { workCodes, workFamilyOf } from "./work";

/** What triage decided a turn needs (`turnRouteSchema` in `core/turn/triage.ts`). */
const turnRoutes = ["chat", "tools", "work"] as const;

/** The kinds section 6's targets are read by (`turnKindOf`). */
const turnKinds = [
  "tool_free",
  "one_tool",
  "tools",
  "voice",
] as const satisfies readonly TurnKind[];

/**
 * The path a settled turn took (TOOL-TURN-COUNTS): the tools-off reply route, the coordinator, a
 * trap refusal, or the cheaper route a spend step-down put it on.
 */
const turnPaths = ["reply", "coordinator", "trap", "degrade"] as const;
export type TurnPath = (typeof turnPaths)[number];

/** `turn.tools`' `kind`: what is counted on the settled turn (tool-use review, item 4). */
export const turnToolKinds = [
  "calls",
  "model_calls",
  "families_offered",
  "families_called",
  "invalid_input",
  "unknown_name",
  "not_granted",
  "parked",
] as const;
export type TurnToolKind = (typeof turnToolKinds)[number];

/** Which reading chose a turn's route (ROUTE-READ): Jev, OpenAI Decisions, or our own code. */
const routeReadings = ["jev", "decisions", "code"] as const;

/** When the danger reading landed against the turn's start (SEC-CRISIS-READ). Never its verdict. */
export const crisisReadOutcomes = ["in_time", "late", "failed"] as const;
/** The path the message came by: words, or a voice note's transcript. */
export const crisisReadPaths = ["text", "voice"] as const;

/** A hedged model call (HEDGE): a second copy started, which copy answered, or both hung. */
const hedgeOutcomes = ["fired", "won", "lost", "both_hung"] as const;

/** Why a routine's run did not go on (ROUTINE-CEILING). */
const routineHeldReasons = ["ceiling", "degrade"] as const;

/** A result's send (OR-RESULTS-ONCE): went, never left, or may have landed. */
const resultSendOutcomes = ["sent", "not_sent", "unknown"] as const;
/** The failure class carried out of `tryToSend` (orchestration review, area 1). */
const resultSendClasses = [
  "ok",
  "server",
  "unreachable",
  "rate",
  "forbidden",
  "bad_request",
  "too_large",
  "blocked",
  "other",
] as const;

/**
 * Why a dead worker's task went back on the queue (orchestration area 3), and what the sweep did
 * with a worker whose conclusion never ended (RSA23): took it for its one more try (`conclude`,
 * one point a stage it reaches), saw that try end (`concluded`), cut that try at its time limit so
 * the tick went on (`cut`), ended it once both tries were spent (`spent`), or ended it on its
 * deadline as the backstop (`late`).
 */
const requeueReasons = [
  "died",
  "paused",
  "conclude",
  "concluded",
  "cut",
  "spent",
  "late",
] as const;

/**
 * How far a conclusion got (RSA23), in the order `concludeWorker` reaches them: begun, the judge
 * answered, the figure readings read, the lead settled, the gaps read, and its row moved. The last
 * one a sweep's try reached is the place a stuck conclusion stops.
 */
export const concludeStages = [
  "begun",
  "judged",
  "figures",
  "lead",
  "gaps",
  "moved",
] as const;
export type ConcludeStage = (typeof concludeStages)[number];

/**
 * Who held a browser, as the family of the work it served (`workFamilyOf`): a person's turn, a job,
 * a watch, an automation and so on. A closed code from the trace, never from anyone's words.
 */
const browserHolderClasses: readonly string[] = Object.freeze([
  ...new Set(workCodes.map((code) => workFamilyOf(code))),
]);

/** Why a browser run ended (BA-COUNTS): the loop's own stops, finished, handed over, continued. */
const browserRunStops = [
  "calls",
  "time",
  "stall",
  "no_effect",
  "finished",
  "handover",
  "continued",
  "closed",
] as const;
export type BrowserRunStop = (typeof browserRunStops)[number];
/** How far a booking got, read by code off the run's pages (`core/browser/stage.ts`), or none. */
const browserRunStages = [
  "none",
  "search",
  "cart",
  "details",
  "review",
  "confirmed",
  "unconfirmed",
] as const;
/** Whether the run had the booking budget. */
const browserRunBudgets = ["booking", "browsing"] as const;
/**
 * Why a press's confirmation was not read whole (BA-LINES-FIELD), or none; `screen_held`: the page
 * a bound press left was held or unscreened, so nothing was asked (SCV6).
 */
const browserConfirmSkips = [
  "none",
  "too_long",
  "added_too_long",
  "screen_held",
] as const;
/** `browser.run_steps`' `kind`: what a run used, one point each. */
const browserRunStepKinds = [
  "model_calls",
  "actions",
  "refuted",
  "vision",
  "questions",
  // W26: what the request policy held in the run, and how many sites showed it an error page.
  "held_requests",
  "held_sites",
  "error_sites",
  // W19: how many cookie boxes the run settled, by the choice made.
  "cookie_rejected",
  "cookie_necessary_only",
  "cookie_accepted",
] as const;

/** How a fan-out ended (CH-FANOUT-MONEY): every item read, or "Read N of M". */
const fanoutOutcomes = ["all", "partial"] as const;

/** A tool result's length against the cut (CH-VERDICT-FIRST): at most 24k, at most 31k, over. */
const toolOutputBuckets = ["le_24k", "le_31k", "gt_31k"] as const;
/** The code worker's tools whose results the cut reaches. */
const toolOutputTools = [
  "bash",
  "python_session",
  "read_file",
  "other",
] as const;

/** A repeated failure's tool: the cut's, and `check_results`' figure and table checks (FG6, B4X). */
const repeatTools = [...toolOutputTools, "check_results"] as const;

/** Why a code job's figure was held (CH-NUMERAL-CITED; coding-harness `figure_hold{reason}`). */
const figureHoldReasons = [
  "unbacked_number",
  "value_mismatch",
  "unconfirmed",
  "conservation_failed",
] as const;

/** The same failure again, as a bucket of how many in a row (CH-REPEAT-COUNT). */
const repeatBuckets = ["2", "3", "4_6", "gt_6"] as const;

/** A memory merge's outcome (MEM-MERGE-GUARD). The health refusal is a day count, below. */
const memoryMergeResults = [
  "accepted",
  "refused_detail",
  "refused_newest",
  "refused_length",
  "refused_shape",
] as const;
/** The script a merged line is in, as a class and never its words. */
const scriptClasses = ["latin", "indic", "other"] as const;

/** Where a save met the cap (MEM-CAP). */
const saveRefusedResults = ["cap", "line", "document", "unasked"] as const;
/** A memory document's size, in lines, as a bucket. */
const memoryLineBuckets = [
  "lt_50",
  "lt_100",
  "lt_200",
  "lt_400",
  "ge_400",
] as const;

/** Every store a "forget X" reaches (ON-FORGET-STORES; `agent/lib/memory/forget.ts`). */
const forgetStores = [
  "memory",
  "moments",
  "messages",
  "memory_page",
  "made_files",
  "workspaces",
  "recipes",
  "errands",
  "groups",
  "investor_desk",
  "money_desk",
  "action_cards",
  "trips",
  "monitors",
  "automations",
  "filed_items",
  "care_reminders",
  "circle_asks",
  "work_desk",
  "team_items",
  "followed_orders",
  "bookings",
  "search_copies",
  "people_sent",
  "session_ledger",
  "mail_messages",
] as const;
/**
 * How a row was matched: as a word, (in shadow) as a substring only, or by a stretch of time (B4's
 * forgetting by window or by conversation, which matches no word).
 */
const forgetRules = ["word", "substring", "window"] as const;
/** A small count, as a bucket. */
const countBuckets = ["0", "1", "2_5", "gt_5"] as const;

/**
 * How a mail was placed as the reply a watch waits for (ON-RECOGNITION, decision FC8): in the
 * chaser's own thread, from the address the mail went to, or on the sender's words alone; or, on
 * a subject watch that names no sender, on its subject's words (round 7, R7-12).
 */
const replyMatchKinds = ["thread", "address", "words", "subject"] as const;
/**
 * What a subject watch's read-out came to (R7-13): every thing it was asked for found in the mail
 * word for word, some, none, the mail not read (the screen held it, or it was gone), or the read or
 * the model failed.
 */
const monitorPullOutcomes = [
  "all",
  "some",
  "none",
  "unread",
  "failed",
] as const;
/**
 * What a placed reply did: closed a chaser with no word to anyone, was a reply watch's hit, or, on
 * the sender's words alone, kept a chaser to fire as planned (the research's `action`).
 */
const replyMatchOutcomes = ["closed", "hit", "kept"] as const;
/** How an errand's reply was looked for (ae-r1): on a mailbox's push, or on the sweep's poll. */
const errandLookVia = ["push", "poll"] as const;
/** What an errand's placed reply did: said a line, or moved its record and said nothing. */
const errandNotifyKinds = [...errandReplyKinds, "chase"] as const;
/** What an errand's case card came to (er-r4, EC1), as `showLiving` says it. */
const errandCardOutcomes = [
  "sent",
  "edited",
  "unchanged",
  "waiting",
  "busy",
  "refused",
] as const;
/** What an errand's provisional reading's leg came to (er-r56). */
const errandProvisionalOutcomes = [
  "kept",
  "not_public",
  "no_results",
  // The screen held, or could not read, every result or the reading written from them (SCV-PV20).
  "screen_held",
  "unsourced",
  "not_held",
  "read",
  "failed",
] as const;
/**
 * What reading an automatic acknowledgement whole came to (esc, EX11): a receipt; an acknowledgement
 * below the receipt line; another kind, which its reading takes; a read unsure or failed; no body to
 * read (the thread read failed, the screen held it, or it was empty); or a body longer than is read,
 * which is never cut to fit.
 */
const errandWholeOutcomes = [
  "receipt",
  "below_line",
  "other_kind",
  "unsure",
  "no_body",
  "too_long",
] as const;
/**
 * Why an escalation tap drafted or sent nothing (esc, EX8): the watch over, something other than a
 * receipt in its log or new mail placed at the last look, their mail not read whole, a draft out of
 * date, the step not earned, their terms, or no address on the organisation's own page.
 */
const errandEscalationHeld = [
  "stopped",
  "come_in",
  "unchecked",
  "out_of_date",
  "not_earned",
  "kept_out",
  "no_address",
] as const;
/**
 * What became of a watch parked on a lapsed sign-in (ae-r2, AE62), and an errand watch's read that
 * failed some other way and parked it on the backoff (ae-decouple, AE96).
 */
const parkedOutcomes = ["parked", "woke", "expired", "read_failed"] as const;
/** The tier a circle name matched on (FC9): exactly, by its start, by containment, or none. */
const circleResolveTiers = ["exact", "prefix", "contains", "none"] as const;
/**
 * What came of it: one exact person acted on; several called that, asked which; a looser match,
 * asked whether it is them; or nobody.
 */
const circleResolveOutcomes = ["one", "several", "asked", "none"] as const;
/**
 * A ticket with a booking reference against the open trips (FC11): the same booking moved, which
 * moves its trip; the same flights again; or no open trip of that booking.
 */
const tripReferenceOutcomes = ["retimed", "same", "none"] as const;

/**
 * What a bill's sums came to when code redid them (B3X4, BX12, and the false findings on
 * correct bills): they add up as stated, a difference was found, its lines are in a layout the
 * check does not read, or too few lines and totals to redo.
 */
const billCheckOutcomes = [
  "clear",
  "differences",
  "abstained",
  "too_few",
] as const;

/**
 * The label on what a session read, written (SEC-KEEP-LABEL, decision LA2): it reached the turn's
 * row, the turn had no row, or the write failed. Either of the last two stops the content.
 */
const taintWriteOutcomes = ["written", "no_row", "failed"] as const;
/**
 * What became of the label when a compaction's summary was written (decision LA3): the session had
 * read nothing; the summary carried nothing from what was read, so the label goes with the words;
 * it carried something, so the label was kept on a turn the compaction keeps; or that label could
 * not be written, so the summary was refused.
 */
const taintCompactionOutcomes = [
  "clean",
  "released",
  "kept",
  "failed",
] as const;
/**
 * A session the framework started in place of a stranded one, as it was told the old lines
 * (decision LA4): labelled because what it starts from was, labelled because of the lines
 * themselves, or not labelled.
 */
const replacedOutcomes = ["carried", "lines", "clean"] as const;

/** A card number's network family, for the carded references at internal (MM-CARD-GUARD). */
const cardFamilies = [
  "visa",
  "mastercard",
  "amex",
  "rupay",
  "maestro",
  "discover",
  "diners",
  "jcb",
  "unionpay",
  "other",
] as const;
/** Whether a card word sat near it. */
const cardContexts = ["carded", "uncarded"] as const;
/** Where it was found. */
const cardSurfaces = ["input", "output", "document", "voice"] as const;

/** The content screen's verdict on a text (`core/content-screen/screen.ts`). */
const screenStatuses = ["clean", "injected", "unscreened"] as const;
/** Where a screened text came from (`core/ports/content-screen.ts`). */
const screenSources = [
  "web_page",
  "document",
  "email",
  "tool_result",
  "image_text",
  "code",
  "person_message",
] as const;
/** Why a window went unread: the host down or slow, the call stopped, too long, or anything else. */
const screenUnreadReasons = [
  "unavailable",
  "aborted",
  "too_long",
  "failed",
  // Left in the queue for the guard's slots, never sent (BOD10, BOV14).
  "queued",
] as const;
/**
 * What a search result asked again came to (WSS11): passed, held by the screen, still unchecked,
 * cut off by the read's budget, or never asked again because the budget ran out first.
 */
const searchRetryOutcomes = [
  "passed",
  "held",
  "unchecked",
  "late",
  "no_time",
] as const;
/**
 * How `show_photo`'s picture of something ended (PIC2): sent; no word of it theirs or ours to search
 * on; the turn's searches used up; the search unread by the screen or failed; no listed page with a
 * picture of it; the picture not sent; or no search or reader where they are.
 */
const pictureOfOutcomes = [
  "sent",
  "unnamed",
  "no_search",
  "unscreened",
  "none_found",
  "not_sent",
  "unavailable",
] as const;
/** The sandbox on a session the screen held: code refused, or run with no network. */
const sandboxScreenOutcomes = ["refused", "no_egress"] as const;

/**
 * The kinds of text a model call carries that the registry's gate counts (PRG20, PRG22), and
 * `stray`: registered text whose artifact or digest the live registry does not hold, of any kind
 * (PRG94).
 */
export const registryTextKinds = [
  "question",
  "system",
  "tool",
  // A message on a session no person writes into that the ledger at the model's door lacks, so the
  // door never handed it, counted on its bound model's call (registry batch 7, PRG225; batch 7b,
  // PRG246).
  "session",
  // A text of a person's own turn that the door never handed their session (the cold check on
  // batch 7b, PRG257), counted apart, since its soak is its own.
  "person-session",
  "stray",
] as const;

/** A label whose list is the plane's own (markets, channels, adapters), checked at the rollup. */
const planeLabel = "plane" as const;
/**
 * A name's labels, each on its list. Only names the hub keeps (`metricLabelNames`): a label named
 * here and not there is dropped at the hub's door and counted as unknown, so it no longer compiles
 * (TLB1).
 */
type Closure = Readonly<
  Partial<Record<MetricLabelName, readonly string[] | typeof planeLabel>>
>;

const llmRoutes = llmRouteSchema.options;
/** What the meter files a call under: a model route, or the content screen's own (BW25). */
const meteredRoutes = [...llmRoutes, screenRoute] as const;
const taskKinds = taskKindSchema.options;

/** People messaging (PX, plan 2.8): every label's closed list, never a name, handle or word. */
const peopleNameOutcomes = [
  "set",
  "auto",
  "taken",
  "refused",
  "too_close",
  "too_soon",
] as const;
const peopleRequestOutcomes = [
  "sent",
  "uniform",
  "accepted",
  "not_now",
  "blocked",
  "lapsed",
  "capped",
  // A link to connect opened, with a card owed (the web's People page, WD5).
  "link",
] as const;
/** A sign-up through a founder's invite link (WD6): a place given, held already, refused, none. */
// A lead's own link's outcomes are a family of their own (WLA2), beside a founder's link's.
const inviteLinkOutcomes = [
  "granted",
  "already",
  "refused",
  "none",
  "lead_granted",
  "lead_already",
  "lead_refused",
] as const;
const peopleListActions = [
  "made",
  "joined",
  "left",
  "renamed",
  "removed",
  "ended",
] as const;
const peopleMessageKinds = [
  "text",
  "gif",
  "picture",
  "audio",
  "video",
  "file",
  "made",
] as const;
const peopleMessageTo = ["person", "list"] as const;
const peopleMessageOutcomes = [
  "sent",
  "held",
  "undone",
  "refused",
  "dropped",
] as const;
const peopleMessageReasons = [
  "none",
  "code",
  "card",
  "key",
  "scope",
  "blocked",
  "market",
  "cross_market",
  "cap",
  "channel",
  "crisis",
  "stopped",
  "minor",
] as const;
const peopleReplyVia = ["reply_to", "window", "words"] as const;
const peopleReplyOutcomes = ["relayed", "to_agent", "read_failed"] as const;
const peopleGuards = [
  "card",
  "code",
  "key",
  "screen",
  "scam",
  "words",
] as const;
/** `flagged` a caution sent or a question asked, `clear` no sign, `read_failed` no reading (PXS4). */
const peopleGuardOutcomes = [
  "refused",
  "masked",
  "flagged",
  "clear",
  "read_failed",
] as const;
const peopleForgetScopes = ["one", "all"] as const;
const peopleForgetOutcomes = ["done", "partly"] as const;
/** `reactionSkips` in `core/turn/triage.ts`, held to it by type, so the two cannot drift (P5). */
const reactionSkipReasons = [
  "no_tone",
  "grave_no_read",
  "danger_not_none",
  "crisis_near",
  "grave_since",
  "behind_reply",
  "not_told",
  "refused",
  "not_fitting",
] as const satisfies readonly ReactionSkip[];
/** A push's ping: accepted, refused by its closed code (`mailPushRefusals`), or what became of it. */
const mailPushPingOutcomes = [
  "accepted",
  ...mailPushRefusals,
  "unknown_mailbox",
  "off",
  "debounced",
] as const;
const mailPushLookOutcomes = [
  "looked",
  "nothing_waiting",
  "no_new_mail",
  "history_expired",
  "lapsed",
  "capped",
  "failed",
  // Their account paused, or a pause nobody could read: the look waited, with nothing read (SAF42).
  "paused",
] as const;
/** What started a look (round 7, R7-6): a push's ping, or the safety read every few hours. */
const mailLookVia = ["push", "safety"] as const;
/**
 * How a consumer of a mailbox came by its mail (round 7, R7-7): from a look's one batch, by a read
 * of its own (it missed a look, has no counter yet, or its mailbox is not pushed), or not at all,
 * where a poll found everything up to the mailbox's counter already had.
 */
const mailConsumerReads = ["batch", "own_read", "covered"] as const;
const mailPushWatchOutcomes = [
  "started",
  "renewed",
  "stopped",
  "stop_failed",
  "renew_failed",
  "dropped_lapsed",
  "dropped_off",
] as const;
const reconnectLineStates = ["soon", "lapsed"] as const;
const reconnectLineOutcomes = [
  "rode",
  "alone",
  "no_address",
  "group",
  "already_told",
] as const;
// Telling someone their own address (AMH13, AMH19): the note given to the model, no name to make
// it from, a reading that did not run (`agent/lib/agent-mail/introduce.ts`), and told, on delivered
// words that say it (`agent/lib/agent-mail/told.ts`). Never the address.
const addressToldOutcomes = ["noted", "no_name", "unread", "told"] as const;
// A second look's codes (SLK13), each from `core/orchestration/second-look.ts`'s closed lists.
const secondLookPointCounts = ["1", "2", "3"] as const;
const secondLookDated = ["dated", "undated"] as const;
const secondLookDecided = [...secondLookBearings, ...secondLookParks] as const;
const secondLookSoon = ["soon", "later"] as const;
const secondLookSent = ["sent", "held", "dropped"] as const;
const secondLookCostOutcomes = [
  "changed",
  "parked",
  "stopped",
  "failed",
] as const;

/** The sources a records read counts (OWN2). */
const recordsKinds = ["mail", "calendar", "contacts", "deals"] as const;
/**
 * Every point name, with the labels it may carry beside its market and population. A name's
 * comment says which row reads it and where it is emitted.
 */
const pointClosures = {
  // TOOL-TURN-COUNTS: one point per kind on a settled turn, its count the value (channel.ts).
  "turn.tools": { kind: turnToolKinds, route: turnPaths },
  // ROUTE-READ: the route a turn took and which reading chose it (triage).
  "turn.route": { route: turnRoutes, kind: routeReadings, channel: planeLabel },
  // SPEED-CERT: webhook to the first bubble delivered, and how many bubbles the reply was.
  "turn.first_bubble": {
    kind: turnKinds,
    route: turnRoutes,
    channel: planeLabel,
  },
  "turn.bubbles": { kind: turnKinds, route: turnRoutes, channel: planeLabel },
  // The "On it" line for work past about 30 s where one reply holds (SXS2-S2-8;
  // `agent/lib/messaging/outbound.ts`), by the route the turn took.
  "turn.on_it": { route: turnRoutes },
  // SEC-CRISIS-READ: on every message, when its danger reading landed, and a turn where a tool
  // ran before it did. Never whether there was a crisis (OV18).
  "crisis.read": { outcome: crisisReadOutcomes, kind: crisisReadPaths },
  "crisis.tool_first": { kind: crisisReadPaths },
  // SENTINEL-RECALL: a reply's `[[work]]` sentinel caught, by the route it was written on.
  "model.sentinel": { route: llmRoutes },
  // HEDGE: a hedged call's copies, and the time to the vendor's headers. The screen's own route
  // too, since its hosted guard hedges a late check (GHD).
  "model.hedge": { outcome: hedgeOutcomes, route: meteredRoutes },
  "model.headers_ms": { route: llmRoutes, adapter: planeLabel },
  // ROUTINE-CEILING: a routine's run held at its person's ceiling or degrade line.
  "routine.held": { outcome: routineHeldReasons },
  // OR-RESULTS-ONCE: each result send, and a result given up on after its last try.
  "result.send": {
    outcome: resultSendOutcomes,
    class: resultSendClasses,
    channel: planeLabel,
  },
  "result.lost": { channel: planeLabel },
  // OR-INSTRUMENTS (`agent/lib/orchestration/terminal.ts`, `sweep.ts`): the queue before the
  // first claim, created to ended, every model call on the task's trace by route (the browser
  // child and the code agent included), a dead worker's requeue, a superseded try's write.
  "task.queue_ms": { kind: taskKinds },
  "task.e2e_ms": { kind: taskKinds, outcome: taskStatuses },
  "task.calls": { kind: taskKinds, route: meteredRoutes },
  // And the sweep's one more try at a conclusion, by the stage it reached (RSA23).
  "task.requeue": {
    kind: taskKinds,
    outcome: requeueReasons,
    stage: concludeStages,
  },
  "task.fenced": { kind: taskKinds },
  // OR-WATCH-LEASES: a watch's reading thrown away by its row's token.
  "monitor.fenced": { kind: monitorKinds },
  // OR-ADMISSION-WAIT, BA-HOLD-TIMEOUT: a browser refused at the gate for none free, by who asked.
  "browser.busy": { class: browserHolderClasses },
  // Existing, closed here: a browser's seconds open to close, now by who held it (OR-INSTRUMENTS).
  "browser.seconds": { class: browserHolderClasses },
  // BA-COUNTS (`ba/lib/session.ts`'s `endRun`): one point a run, and what it used.
  "browser.run": {
    outcome: browserRunStops,
    stage: browserRunStages,
    state: browserRunBudgets,
    kind: browserConfirmSkips,
  },
  "browser.run_steps": { kind: browserRunStepKinds, outcome: browserRunStops },
  // CH-FANOUT-MONEY: a fan-out's end.
  "fanout.read": { outcome: fanoutOutcomes },
  // CH-VERDICT-FIRST: a code tool's result length against the cut.
  "tool.output": { kind: toolOutputTools, class: toolOutputBuckets },
  // CH-NUMERAL-CITED: a figure held, by why.
  "judge.held": { kind: figureHoldReasons },
  // CH-REPEAT-COUNT: the same failure of a code tool again.
  "tool.repeat_failure": { kind: repeatTools, state: repeatBuckets },
  // MEM-MERGE-GUARD: a merge's outcome, other than the health refusal.
  "memory.merge": { result: memoryMergeResults, class: scriptClasses },
  // MEM-CAP: a save refused at the cap, and each document's size each night.
  "memory.save_refused": { result: saveRefusedResults },
  "memory.lines": { class: memoryLineBuckets },
  // ON-FORGET-STORES: rows a forget reached, by store and rule, and identifiers it added.
  "forget.rows": { kind: forgetStores, result: forgetRules },
  "forget.identifiers_added": { class: countBuckets },
  // DC-MISSING-PROB: a quick question answered with a value and no probability, per work code
  // and never per family, so the family of the question cannot be read off it.
  "decide.value_only": { kind: workCodes },
  // DC-DRIFT-ALARM: the adapter that answered triage.
  "triage.answered": { adapter: planeLabel },
  // MM-CARD-GUARD: carded references by network family, at `internal`.
  "card.reference": {
    kind: cardFamilies,
    state: cardContexts,
    surface: cardSurfaces,
  },
  // ON-RECOGNITION (ontology I5; BG2-F's FC8, FC9 and FC11), names nobody foresaw, added by BG-2's
  // integrator (decision B2X5). The research's `action` and `tier` are
  // carried as `outcome` and `kind`, the closed label names every point already uses.
  "monitor.reply_match": { kind: replyMatchKinds, outcome: replyMatchOutcomes },
  // A subject watch's read-out (R7-13; `agent/lib/monitors/pull.ts`): a code, never a value.
  "monitor.pull": { outcome: monitorPullOutcomes },
  // An errand's replies (ae-r1, AE9; `agent/lib/monitors/sweep.ts`): each placed reply's kind and
  // how it was looked for, landing to the delivered line in ms, and per errand whether a look said
  // a line or moved its record silently. Counts and codes only, never a word, a name or an address.
  "monitor.reply_kind": { kind: errandReplyKinds, via: errandLookVia },
  "monitor.reply_latency_ms": { via: errandLookVia },
  "errand.notify": { kind: errandNotifyKinds },
  "errand.silent": { kind: errandReplyKinds },
  // An automatic acknowledgement read whole before an escalation may rest on it (esc, EX11).
  "errand.read_whole": { outcome: errandWholeOutcomes },
  "errand.card": { outcome: errandCardOutcomes },
  "errand.provisional": { outcome: errandProvisionalOutcomes },
  "errand.provisional_matched": {},
  "errand.closed": {},
  "errand.trip_filed": {},
  // Offered on a line of its own once its window passed in silence (esc, EX6), by its step.
  "errand.escalation_offered": { rung: escalationRungIds },
  "errand.escalation_drafted": { rung: escalationRungIds },
  "errand.escalation_sent": { rung: escalationRungIds },
  "errand.escalation_lodged": { rung: escalationRungIds },
  "errand.escalation_further": { rung: escalationRungIds },
  "errand.escalation_held": { why: errandEscalationHeld },
  // A reply's line left sending by a process that died, said again: it may have gone (core-build,
  // AE133). A count of the one window a line can go twice.
  "errand.retold_uncertain": {},
  // A watch parked on a lapsed sign-in, woken on the reconnect, or ended unrenewed (ae-r2, AE62;
  // `agent/lib/monitors/sweep.ts`). `kind` only where one watch parked.
  "monitor.parked_connection": { kind: monitorKinds, outcome: parkedOutcomes },
  "circle.person_resolved": {
    kind: circleResolveTiers,
    outcome: circleResolveOutcomes,
  },
  "trip.reference_link": { outcome: tripReferenceOutcomes },
  // A name nobody foresaw, added by BG-3's integrator (decision B3X4).
  "bill.check": { outcome: billCheckOutcomes },
  // SEC-KEEP-LABEL's three, names nobody foresaw, added by BG4-F (decision LA5), each emitted in `agent/lib/messaging/taint.ts`: every write of the label, what
  // became of it at a summary, and a replaced session's start.
  "taint.write": { outcome: taintWriteOutcomes },
  "taint.compaction": { outcome: taintCompactionOutcomes },
  "replaced.tainted": { outcome: replacedOutcomes },
  // The content screen (decisions GU1, WGD4), added by W2, each emitted in
  // `agent/lib/messaging/screen.ts`: the verdict on a text and where it came from, how long the
  // whole text took, why a window went unread, and what the sandbox did with a held session.
  "content_screen.checks": {
    outcome: screenStatuses,
    kind: screenSources,
  },
  "content_screen.check_ms": { kind: screenSources },
  // A read the screen already made of the very same words, met again and noted on the session
  // (the browser's kept read, SCW1, SCX4): its verdict and its source, apart from the checks.
  "content_screen.kept": {
    outcome: screenStatuses,
    kind: screenSources,
  },
  // The longest a queued read's checks waited for the guard's slots (BOD10, BOV14).
  "content_screen.slot_wait_ms": { kind: screenSources },
  "content_screen.unread": { outcome: screenUnreadReasons },
  // A search result asked again after an unanswered or failed check (WSS11), by what it came to.
  "content_screen.search_retry": { outcome: searchRetryOutcomes },
  // A picture of something asked for by its name (PIC2), by how it ended: sent, or why not.
  "picture.of": { outcome: pictureOfOutcomes },
  // Each window that held, once (CO-7): `kind` the copy it was read in, `class` the guard's
  // category folded to a code, `state` the score's band. Codes only, never the guard's words.
  "content_screen.held": {
    kind: heldCopies,
    class: heldCategories,
    state: heldBands,
  },
  // A held read's second read (C3): it agrees and the session escalates, it differs (a clear no),
  // or it could not be read and the session escalates.
  // Which read it was (OWN222): the session's escalation, or the release of our own held words.
  "content_screen.second_read": {
    outcome: ["agrees", "differs", "unread"],
    use: ["escalate", "release"],
  },
  // A browser reading's hold the guard could not place, read on the decision layer (SRH15):
  // released on its clear no, or kept whole. Codes only.
  "content_screen.placing": { outcome: ["released", "kept"] },
  // A coordinator's question with its own recommended choice (C3): asked, or gone ahead with it.
  "ask.recommended": { outcome: ["asked", "went_ahead"] },
  // A call refused in the run of a routine that only looks things up (RV-2,
  // `agent/lib/messaging/taint.ts`): nothing but the count and its market.
  "routine.only_reads_refused": {},
  "sandbox.screen_hold": { outcome: sandboxScreenOutcomes },
  // People messaging (PX, v0.19.0), names nobody foresaw, added by its integrator (PXI7): each
  // emitted in `agent/lib/circles` or `agent/tools/people-*.ts`. Codes only.
  "people.name": { outcome: peopleNameOutcomes },
  "people.request": { outcome: peopleRequestOutcomes },
  "invites.link": { outcome: inviteLinkOutcomes },
  "people.list": { action: peopleListActions },
  "people.message": {
    kind: peopleMessageKinds,
    to: peopleMessageTo,
    outcome: peopleMessageOutcomes,
    reason: peopleMessageReasons,
  },
  "people.reply": { via: peopleReplyVia, outcome: peopleReplyOutcomes },
  "people.guard": { guard: peopleGuards, outcome: peopleGuardOutcomes },
  "people.forget": { scope: peopleForgetScopes, outcome: peopleForgetOutcomes },
  // Why no reaction went on a message, once per message (P5, KV4; `agent/lib/messaging/reacting.ts`).
  "reaction.skipped": { channel: planeLabel, reason: reactionSkipReasons },
  // Gmail's push (GPU11; `agent/channels/mail-push.ts`, `agent/lib/mail-push/`): no address, id or
  // hash ever rides on one, only these codes and the market.
  "mail_push.ping": { outcome: mailPushPingOutcomes },
  "mail_push.look": { outcome: mailPushLookOutcomes, via: mailLookVia },
  "mail_push.woke": {},
  "mail_push.watch": { outcome: mailPushWatchOutcomes },
  "mail_push.lag_ms": {},
  // A safety read that found mail no ping announced (round 7's cold check): the market alone.
  "mail_push.missed": {},
  // One history read feeds every mail consumer (round 7, R7-7; `compose/watch.ts` for the calls,
  // `agent/lib/mail-push/` and each consumer for how it came by its mail): counts and codes only.
  "mail.calls": { kind: mailConsumers },
  "mail.consumer_read": { kind: mailConsumers, outcome: mailConsumerReads },
  // The reconnect line inside a reply (GPU18; `agent/lib/google-workspace/reconnect.ts`).
  "connect.reconnect_line": {
    state: reconnectLineStates,
    outcome: reconnectLineOutcomes,
  },
  // Telling someone their own address, once (AMH13, AMH19).
  "agent_mail.address_told": { outcome: addressToldOutcomes },
  // The one offer of iMessage on Telegram (IMO9; `agent/lib/messaging/imessage-offer.ts`): what a
  // reply's offer came to, by a closed code, never who or what they said.
  "channel.link_offer": { outcome: linkOfferOutcomes },
  // A second look (SLK13; `agent/lib/orchestration/second-look.ts`): what it came to at each step.
  "second_look.queued": {
    kind: taskKinds,
    class: secondLookPointCounts,
    state: secondLookDated,
  },
  "second_look.skipped": { reason: secondLookSkips },
  "second_look.started": {},
  "second_look.wait_ms": {},
  "second_look.decided": { outcome: secondLookDecided },
  "second_look.changed": {
    outcome: ["corrects", "changes_plan"],
    state: secondLookSoon,
    result: secondLookSent,
  },
  "second_look.parked": { reason: secondLookParks },
  "second_look.stopped": { reason: secondLookStops },
  "second_look.cost_micros": { outcome: secondLookCostOutcomes },
  // The prompt registry's runtime gate (design 5.3, PRG20 and PRG22; `noteUnregistered` in
  // `compose/gated-ports/llm-chain.ts`, for `decide`, `complete` and every bound model's call): a
  // call's texts that came in as plain words, by the kind of text. A metric, not yet a refusal.
  "registry.unregistered": { kind: registryTextKinds },
  // The held-read store (SXS2-S1-4; `compose/research.ts`, the gated search and connector ports,
  // `forgetResearchOf`): how a person's own read was served, and a write's or a push's drop.
  "read.cache": {
    kind: heldStoreKinds,
    outcome: readCacheOutcomes,
    reason: countedDropReasons,
  },
  // Reads done ahead (SXS2-S1-4; `agent/lib/speculation/run.ts`, and the store for a take or a
  // lapse): started, what came of each and why one was refused, and the time a take saved.
  "speculation.started": {
    kind: speculationKindNames,
    trigger: speculationTriggers,
  },
  "speculation.outcome": {
    kind: speculationKindNames,
    trigger: speculationTriggers,
    outcome: speculationOutcomes,
    reason: speculationRefusals,
  },
  "speculation.saved_ms": {
    kind: speculationKindNames,
    trigger: speculationTriggers,
  },
  // Triage's fifth part (step S2; `agent/lib/messaging/reacting.ts`): the read it named likeliest,
  // or none, and the band of the chance it gave.
  "triage.first_read": { kind: firstReadNamed, band: chanceBands },
  // A job's read of their own records (OWN2, OWN11; `agent/tools/tally.ts`): codes and counts.
  // A count turned down before any read says why (RLY20, RLY25): no window named, no day of it
  // already happened, the job's calls or relayed calls spent, or the same count died in the job.
  "records.read": {
    kind: recordsKinds,
    outcome: [
      "complete",
      "cut",
      "failed",
      "no_from",
      "no_window",
      "refused_calls",
      "refused_relay",
      "refused_rerun",
    ],
    via: ["grant", "held", "none"],
  },
  "records.rows": { kind: recordsKinds },
  "records.calls": { kind: recordsKinds, via: ["grant", "held", "none"] },
  // A count's second read of first-time senders (QCN14): how many it moved, kept or had no answer for.
  "records.sender_kinds": { outcome: ["moved", "kept", "unanswered"] },
  // The shape a job's answer went in, and its length (OWN5, OWN11; `agent/lib/orchestration/fan-in.ts`).
  "answer.shape": { outcome: ["full", "short"] },
  "answer.chars": { outcome: ["full", "short"] },
  // A document a job's worker made, by what its check came to (RSA40 to RSA43, RSA65;
  // `checkedMadeDocuments` in agent/lib/orchestration/fan-in.ts): every statement stood, some of
  // it nothing could confirm, part of it found wrong, or no check could be made.
  "result.document": {
    outcome: ["stood", "unchecked", "wrong", "not_checked", "trimmed"],
  },
  // A model's sentences read for a file said to be here or sent where none goes (RSA101;
  // `withoutFileHere` in agent/lib/orchestration/fan-in.ts): all kept, some dropped, none left.
  "answer.file_promise": { outcome: ["kept", "dropped", "none_left"] },
  // A composed answer's or pick line's sentences that fail by form, read on the decision layer
  // (OWN186, CBF5; `composed` in agent/lib/orchestration/fan-in.ts), counted by whether the
  // reading said a clear yes to every one of them: the rate true rephrases are lost to a no.
  "answer.composed_read": { outcome: ["yes", "no"] },
  // Whether an answer gives fewer of the things they named than they asked for, said first
  // (RSA108; `resultWords` in agent/lib/orchestration/fan-in.ts): short, or none read.
  "answer.count_short": { outcome: ["short", "none"] },
  // The parts of a made document its check cut, counted by reason, and whether it went made again
  // without them or was held whole (RSA102; `deliverIfFinished` in agent/lib/orchestration/fan-in.ts).
  "result.document_cut": {
    id: [
      "contradicted",
      "steered",
      "unproven",
      "unread",
      "other",
      "copies_steering",
    ],
    outcome: ["trimmed", "held"],
  },
  // Why a made document with a part cut was held whole and not made again (RSA102): a line no judge
  // was asked of copies a flagged page, parts past the 48 asked, its title cut, nothing checkable
  // left, a reason that holds, no record of it, not one that can be made again (a deck, a sheet, a
  // part not found or never judged), its read-back holding more than was kept, or a remake failed.
  "result.document_hold": {
    outcome: [
      "copies_steering",
      "past_cap",
      "title_cut",
      "nothing_left",
      "holds_reason",
      "no_record",
      "not_made_again",
      "read_back",
      "make_failed",
    ],
  },
} as const satisfies Readonly<Record<string, Closure>>;

type CounterPointName = keyof typeof pointClosures;
export const counterPointNames = [
  "turn.tools",
  "turn.route",
  "turn.first_bubble",
  "turn.bubbles",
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
  "browser.seconds",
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
  "monitor.reply_match",
  "monitor.pull",
  "monitor.reply_kind",
  "monitor.reply_latency_ms",
  "errand.notify",
  "errand.silent",
  "errand.read_whole",
  "errand.card",
  "errand.provisional",
  "errand.provisional_matched",
  "errand.closed",
  "errand.trip_filed",
  "errand.escalation_offered",
  "errand.escalation_drafted",
  "errand.escalation_sent",
  "errand.escalation_lodged",
  "errand.escalation_further",
  "errand.escalation_held",
  "errand.retold_uncertain",
  "monitor.parked_connection",
  "circle.person_resolved",
  "trip.reference_link",
  "bill.check",
  "taint.write",
  "taint.compaction",
  "replaced.tainted",
  "content_screen.checks",
  "content_screen.check_ms",
  "content_screen.kept",
  "content_screen.slot_wait_ms",
  "content_screen.unread",
  "content_screen.search_retry",
  "picture.of",
  "content_screen.held",
  "content_screen.second_read",
  "content_screen.placing",
  "ask.recommended",
  "routine.only_reads_refused",
  "sandbox.screen_hold",
  "people.name",
  "people.request",
  "invites.link",
  "people.list",
  "people.message",
  "people.reply",
  "people.guard",
  "people.forget",
  "reaction.skipped",
  "mail_push.ping",
  "mail_push.look",
  "mail_push.woke",
  "mail_push.watch",
  "mail_push.lag_ms",
  "mail_push.missed",
  "mail.calls",
  "mail.consumer_read",
  "connect.reconnect_line",
  "agent_mail.address_told",
  "channel.link_offer",
  "second_look.queued",
  "second_look.skipped",
  "second_look.started",
  "second_look.wait_ms",
  "second_look.decided",
  "second_look.changed",
  "second_look.parked",
  "second_look.stopped",
  "second_look.cost_micros",
  "registry.unregistered",
  "read.cache",
  "speculation.started",
  "speculation.outcome",
  "speculation.saved_ms",
  "triage.first_read",
  "records.read",
  "records.rows",
  "records.calls",
  "records.sender_kinds",
  "answer.shape",
  "answer.chars",
  "result.document",
  "answer.file_promise",
  "answer.composed_read",
  "result.document_cut",
  "result.document_hold",
  "answer.count_short",
] as const satisfies readonly CounterPointName[];

/** Every value one label holds across this round's points, for the operator API's lists. */
function valuesOf(label: string): readonly string[] {
  const values = new Set<string>();
  for (const closure of Object.values<Closure>(pointClosures)) {
    const list = ownEntry(closure, label);
    if (list !== undefined && list !== planeLabel) {
      for (const value of list) values.add(value);
    }
  }
  return [...values];
}

/** Every `outcome` a point of this round can carry, for `/series?by=outcome`. */
export function counterPointOutcomes() {
  return valuesOf("outcome");
}

/** Every `route` a point of this round can carry, for `/series?by=route`. */
export function counterPointRoutes() {
  return valuesOf("route");
}

/**
 * The day counts: names whose code would come from what someone said, each with every code it
 * may hold. They are never points (EQ17, EQ62): a health refusal of a merge would say a health line
 * exists; the capture funnel and the consent question say what someone stated and answered.
 */
const dayCountCodes = {
  "memory.merge": ["refused_health"],
  "memory.capture": [
    "stated_saved",
    "stated_asked",
    "stated_unsaved",
    "unstated_saved",
    "second_look_saved",
  ],
  "memory.consent": ["asked", "given", "declined", "taken_away", "asked_again"],
  "memory.health": ["list_yes", "question_yes", "both_no", "timeout"],
  // Feedback from the chat (FBK13): what a note was offered or stored about, by its area, and why
  // a draft or a note was turned back. A person's complaint is what someone said, so a day count.
  // `held` is an offer code refused near a crisis, in incognito or again too soon (FBK17).
  "feedback.offered": feedbackAreas,
  "feedback.stored": feedbackAreas,
  "feedback.refused": ["detail", "unchecked", "limit", "held"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

type CounterDayCountName = keyof typeof dayCountCodes;
export const counterDayCountNames = [
  "memory.merge",
  "memory.capture",
  "memory.consent",
  "memory.health",
  "feedback.offered",
  "feedback.stored",
  "feedback.refused",
] as const satisfies readonly CounterDayCountName[];

/** Whether a name and a code make a day count this list allows. */
export function isCounterDayCount(name: string, code: string) {
  const codes = ownEntry<readonly string[]>(dayCountCodes, name);
  return codes?.includes(code) ?? false;
}

/** The labels every point keeps beside its own. Population from its list, market from the plane. */
const everyPoint = {
  population: populations,
  market: planeLabel,
} as const satisfies Closure;

function closureOf(name: string): Closure | undefined {
  const own = ownEntry<Closure>(pointClosures, name);
  return own === undefined ? undefined : { ...everyPoint, ...own };
}

/** Whether a name is this round's, as a point or as a day count only. */
function isCounterName(name: string) {
  return (
    Object.hasOwn(pointClosures, name) || Object.hasOwn(dayCountCodes, name)
  );
}

/**
 * A label's own list for the rollups: an empty one for a label the name never carries (and for
 * every label of a day-count-only name), undefined for a name outside this round, and for a label
 * whose list is the plane's.
 */
export function counterLabelList(
  metric: string,
  label: string
): readonly string[] | undefined {
  if (!isCounterName(metric)) return undefined;
  const list = ownEntry(closureOf(metric) ?? {}, label);
  if (list === planeLabel) return undefined;
  return list ?? [];
}

interface CounterClosed<T> {
  readonly clean: T;
  /** Labels this name may not carry at all. */
  readonly notAllowed: number;
  /** Values that are not on their label's list. */
  readonly offList: number;
}

/**
 * A point's labels, closed. A name outside this round comes back as it was. A day-count-only name
 * keeps nothing at all, and each label it had is counted as one it may not carry.
 */
export function closeCounterLabels(
  name: string,
  labels: MetricLabels
): CounterClosed<MetricLabels> {
  if (!isCounterName(name)) return { clean: labels, notAllowed: 0, offList: 0 };
  const closure = closureOf(name);
  let notAllowed = 0;
  let offList = 0;
  const kept: [string, string][] = [];
  for (const [label, given] of Object.entries(labels)) {
    // A label left out is not a label at all.
    const present = z.string().safeParse(given);
    if (!present.success) continue;
    const value = present.data;
    const list = closure === undefined ? undefined : ownEntry(closure, label);
    if (list === undefined) {
      notAllowed += 1;
      continue;
    }
    if (list !== planeLabel && !list.includes(value)) {
      offList += 1;
      continue;
    }
    kept.push([label, value]);
  }
  return { clean: Object.fromEntries(kept), notAllowed, offList };
}

// Span attributes ---------------------------------------------------------------------------

/** A tool list's fingerprint: 8 lower-case hex characters, and nothing else. */
const fingerprintPattern = /^[0-9a-f]{8}$/u;

/** The length bucket of the text a page read gave the model (BA-COUNTS, BA-LINES-FIELD's T). */
const pageTextBuckets = ["le_4k", "le_12k", "le_24k", "gt_24k"] as const;

/** A whole count of something, never below zero. */
const wholeCount = z.number().int().nonnegative();

/**
 * The attributes this round adds, each on the spans that may carry it and its values closed: a
 * count on `model.call`, the fingerprint by its pattern, the bucket from its list.
 */
const spanAttributeClosures = {
  cache_write_tokens: { on: ["model.call"], value: wholeCount },
  fixed_tokens: { on: ["model.call"], value: wholeCount },
  unsent_tool_tokens: { on: ["model.call"], value: wholeCount },
  tools_fingerprint: {
    on: ["model.call"],
    value: z.string().regex(fingerprintPattern),
  },
  text_bucket: { on: ["page.read"], value: z.enum(pageTextBuckets) },
  artifact_set: {
    on: ["model.call", "triage.decide"],
    value: z.string().regex(artifactSetPattern),
  },
  // What one browser step did (BW22), why a browser call or a page fetch did not go through
  // (BW23), and how a job ended (BW24): lists, whole numbers and a domain's shape alone.
  site_domain: {
    on: ["browser.step"],
    value: z.string().regex(registrableDomainPattern),
  },
  frame_kind: { on: ["browser.step"], value: z.enum(stepFrameKinds) },
  followed: { on: ["browser.step"], value: z.enum(stepFollows) },
  see_channel: {
    on: ["browser.step", "page.read"],
    value: z.enum(seeChannels),
  },
  screen_ms: { on: ["browser.step", "page.read"], value: wholeCount },
  page_ms: { on: ["browser.step"], value: wholeCount },
  guard_calls: { on: ["browser.step", "page.read"], value: wholeCount },
  reason_code: { on: ["tool.execute"], value: z.enum(toolStopReasons) },
  stop_reason: { on: ["job.background"], value: z.enum(jobEndings) },
} as const satisfies Readonly<
  Record<string, { readonly on: readonly string[]; readonly value: z.ZodType }>
>;

/**
 * A span's attributes, with this round's own closed: one a span may not carry is dropped and
 * counted as not allowed, and a value off its list or shape is dropped and counted as suspect.
 * Every other attribute comes back as it was.
 */
export function closeCounterSpan(
  name: string,
  attributes: SpanAttributes
): CounterClosed<SpanAttributes> {
  let notAllowed = 0;
  let offList = 0;
  const kept: [string, string | number | boolean | undefined][] = [];
  for (const [attribute, value] of Object.entries(attributes)) {
    const closure = ownEntry<{
      readonly on: readonly string[];
      readonly value: z.ZodType;
    }>(spanAttributeClosures, attribute);
    if (closure === undefined) {
      kept.push([attribute, value]);
      continue;
    }
    if (!closure.on.includes(name)) {
      notAllowed += 1;
      continue;
    }
    if (!closure.value.safeParse(value).success) {
      offList += 1;
      continue;
    }
    kept.push([attribute, value]);
  }
  return { clean: Object.fromEntries(kept), notAllowed, offList };
}

// Buckets and the fingerprint, as pure functions -------------------------------------------

/** A code tool's result length against the cut (CH-VERDICT-FIRST). */
export function toolOutputBucketOf(chars: number) {
  if (chars <= 24_000) return "le_24k" as const;
  if (chars <= 31_000) return "le_31k" as const;
  return "gt_31k" as const;
}

/** What a page read gave the model, by length (BA-COUNTS). */
export function pageTextBucketOf(chars: number) {
  if (chars <= 4000) return "le_4k" as const;
  if (chars <= 12_000) return "le_12k" as const;
  if (chars <= 24_000) return "le_24k" as const;
  return "gt_24k" as const;
}

/**
 * Which tool list a call carried, as 8 hex characters over its sorted, de-duplicated names (CX-COUNT):
 * enough to tell a route's variants apart and count cold first calls per variant, and nothing a
 * person said. FNV-1a, because `core` holds no hash library; two variants share one with odds near
 * k²/2³³ for k variants, about 1 in 70 million for 10 (decision IN15). Spans only, never a label.
 */
export function toolListFingerprint(names: readonly string[]) {
  const text = [...new Set(names)].toSorted().join("\n");
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}
