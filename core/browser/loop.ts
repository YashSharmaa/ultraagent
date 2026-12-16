/**
 * How long one browser run may go on, and when it is going round in circles. The budget is
 * counted in model calls and seconds: a booking gets 30 calls and 180 seconds, anything else 15
 * and 90. A warning comes at three quarters of it, so what was done can still be reported. A run
 * whose page has not changed across four actions in a row stops, and so does one whose last three
 * presses did nothing. Repeating one action is nudged, never blocked, at 5, 8 and 12 times in the
 * last 20, and at 3 times in the last 6.
 *
 * Ported from Browser Use (the browser-use/browser-use repository, MIT, "Copyright (c) 2024
 * Gregor Zunic", full text in `licenses/browser-use-MIT.txt`), commit b49a68e4,
 * `browser_use/agent/views.py` lines 95-250: PageFingerprint, `_normalize_action_for_hash`,
 * ActionLoopDetector and its nudges. Changed: re-expressed in TypeScript as pure functions over
 * an immutable state; an action's key is kept as its normalised text rather than a SHA-256 prefix,
 * since core has no hashing; a stall stops the run after 4 unchanged pages where Browser Use only
 * nudges after 5; the nudges are worded for this worker.
 *
 * The thresholds of 3 in 6 and a stop after 3 presses that did nothing are from Nanobrowser
 * (the nanobrowser/nanobrowser repository, Apache-2.0, "the Nanobrowser authors", full text
 * in `licenses/apache-2.0.txt`), commit 19dc8e8a, `src/agent/guards.ts` lines 7-11, numbers only.
 * This file is modified from both.
 */

const loopLimits = {
  booking: { calls: 30, ms: 180_000 },
  other: { calls: 15, ms: 90_000 },
  /** At this share of either limit, the run is told to report what it has so far. */
  warnAt: 0.75,
  window: 20,
  nudgeAt: [5, 8, 12],
  repeatWindow: 6,
  repeatLimit: 3,
  /** Consecutive actions after which the page has not changed at all. */
  stallAfter: 4,
  /** Consecutive presses that did nothing. */
  noEffectStop: 3,
} as const;

export interface LoopState {
  /** Model calls this run has made, counted as the worker's browser tool calls. */
  readonly calls: number;
  /** A booking or purchase, which gets the bigger budget. */
  readonly booking: boolean;
  /** The last 20 actions, each by its normalised key. */
  readonly actions: readonly string[];
  /** The page after the last action, by address and fingerprint. */
  readonly lastPage?: string | undefined;
  /** Actions in a row after which the page was exactly what it had been. */
  readonly unchanged: number;
  /** Presses in a row that did nothing at all. */
  readonly noEffect: number;
  readonly warned: boolean;
  /**
   * Each address this run has reached, up to the budget's own size. A call that reaches a new
   * page is progress, and each one earns one more call, up to twice the budget: a flow of thirty
   * pages cannot be done in thirty calls, while a run going round in circles reaches nothing new.
   */
  readonly reached: readonly string[];
}

export function newLoop(booking = false): LoopState {
  return {
    calls: 0,
    booking,
    actions: [],
    unchanged: 0,
    noEffect: 0,
    warned: false,
    reached: [],
  };
}

/** Words that make a run a booking: what it is on, and what it is asked to finish. */
const bookingWords =
  /(?<![\p{L}\p{N}])(?:book(?:ing)?|reserv(?:e|ation)|check ?out|party size|guests?|tickets?|seats?|flights?|hotel|table for|appointment|deposit|place (?:your )?order|basket|cart)(?![\p{L}\p{N}])/iu;

export function bookingLike(text: string) {
  return bookingWords.test(text);
}

/** Words of someone asking for work done on a site, beyond the booking words. */
const siteWorkWords =
  /(?<![\p{L}\p{N}])(?:buy|purchase|order|subscribe|register|sign (?:me )?up|apply|fill (?:in|out)|as far as|last step|on (?:the|their|that) (?:site|website|page))(?![\p{L}\p{N}])/iu;

/**
 * Whether what someone asked, in their own words, is itself work on a site: a booking, a
 * purchase, a sign-up or a form, or taking one as far as a step. Read off the person's request
 * only, never off a model's label for it (decision RC3).
 */
export function asksForSiteWork(request: string) {
  return bookingLike(request) || siteWorkWords.test(request);
}

/** What one action is, for counting repeats: what it does and to what, not how it was worded. */
export interface LoopAction {
  readonly type: string;
  readonly ref?: string | undefined;
  readonly text?: string | undefined;
  readonly option?: string | undefined;
  readonly key?: string | undefined;
  readonly url?: string | undefined;
  readonly pages?: number | undefined;
}

/** Browser Use `_normalize_action_for_hash`: a click by its element, a fill by element and text. */
export function actionKey(action: LoopAction) {
  switch (action.type) {
    case "click":
    case "check":
      return `${action.type}|${action.ref ?? ""}`;
    case "fill":
      return `fill|${action.ref ?? ""}|${(action.text ?? "").trim().toLowerCase()}`;
    case "select":
      return `select|${action.ref ?? ""}|${(action.option ?? "").trim().toLowerCase()}`;
    case "navigate":
      return `navigate|${action.url ?? ""}`;
    case "scroll":
      return `scroll|${(action.pages ?? 1) >= 0 ? "down" : "up"}|${action.ref ?? ""}`;
    case "find_text":
      return `find|${(action.text ?? "").trim().toLowerCase()}`;
    case "press":
      return `press|${action.ref ?? ""}|${action.key ?? ""}`;
    default:
      return action.type;
  }
}

/** One model call made. */
export function countCall(loop: LoopState): LoopState {
  return { ...loop, calls: loop.calls + 1 };
}

/**
 * One action done, the page it acted on and the page it left: whether the action changed the page
 * at all, and whether a press did nothing.
 */
export function recordAction(
  loop: LoopState,
  action: LoopAction,
  before: { readonly url: string; readonly fingerprint: string },
  after: { readonly url: string; readonly fingerprint: string },
  refuted: boolean
): LoopState {
  const same =
    before.url === after.url && before.fingerprint === after.fingerprint;
  return {
    ...loop,
    actions: [...loop.actions, actionKey(action)].slice(-loopLimits.window),
    lastPage: `${after.url}#${after.fingerprint}`,
    reached:
      loop.reached.includes(after.url) ||
      loop.reached.length >= loopLimits.booking.calls
        ? loop.reached
        : [...loop.reached, after.url],
    unchanged: same ? loop.unchanged + 1 : 0,
    noEffect: refuted ? loop.noEffect + 1 : 0,
  };
}

export type LoopStop = "calls" | "time" | "stall" | "no_effect";

export interface LoopVerdict {
  readonly stop?: LoopStop | undefined;
  /** Said with the next result, never blocking. */
  readonly nudge?: string | undefined;
  /** Three quarters of the budget is gone. Said once. */
  readonly warn?: string | undefined;
}

function mostRepeated(actions: readonly string[]) {
  const counts = new Map<string, number>();
  for (const action of actions) {
    counts.set(action, (counts.get(action) ?? 0) + 1);
  }
  return Math.max(0, ...counts.values());
}

/** Where the run stands: stopped, nudged, warned, or none of those. */
export function loopVerdict(loop: LoopState, elapsedMs: number): LoopVerdict {
  const base = loop.booking ? loopLimits.booking : loopLimits.other;
  const limit = {
    calls: base.calls + Math.min(loop.reached.length, base.calls),
    ms: base.ms,
  };
  if (loop.calls >= limit.calls) return { stop: "calls" };
  if (elapsedMs >= limit.ms) return { stop: "time" };
  if (loop.unchanged >= loopLimits.stallAfter) return { stop: "stall" };
  if (loop.noEffect >= loopLimits.noEffectStop) return { stop: "no_effect" };
  const nudges: string[] = [];
  const repeats = mostRepeated(loop.actions);
  const level = loopLimits.nudgeAt.findLast((at) => repeats >= at);
  if (level !== undefined) {
    nudges.push(
      `You have repeated one action ${String(repeats)} times in the last ${String(loop.actions.length)}. ${
        level >= 12
          ? "If each one is not making progress, a different approach will get there faster."
          : level >= 8
            ? "Is each one still making progress? If not, try a different element or way."
            : "If that is not making progress, reconsider the approach."
      }`
    );
  } else if (
    mostRepeated(loop.actions.slice(-loopLimits.repeatWindow)) >=
    loopLimits.repeatLimit
  ) {
    nudges.push(
      "The same action three times in the last six: it is probably not doing what you expect. Try another way."
    );
  }
  if (loop.unchanged >= 2) {
    nudges.push(
      `The page has not changed across ${String(loop.unchanged)} actions in a row. Read it again and try something else; at ${String(loopLimits.stallAfter)} the run stops.`
    );
  }
  const used = Math.max(loop.calls / limit.calls, elapsedMs / limit.ms);
  const warn =
    !loop.warned && used >= loopLimits.warnAt
      ? `Three quarters of this run's budget (${String(limit.calls)} calls, ${String(limit.ms / 1000)} seconds) is used. Finish the step you are on, then report exactly how far it got and what is left.`
      : undefined;
  return {
    nudge: nudges.length > 0 ? nudges.join(" ") : undefined,
    warn,
  };
}

/** What the model is told when a run stops, and so reports. */
export function loopStopLine(stop: LoopStop, booking: boolean) {
  const limit = booking ? loopLimits.booking : loopLimits.other;
  switch (stop) {
    case "calls":
      // No count: reaching new pages raises the limit past the base figure (cold audit 283).
      return "This browser has used its calls. Stop, and report exactly how far it got and what is left.";
    case "time":
      return `This browser has used its ${String(limit.ms / 1000)} seconds. Stop, and report exactly how far it got and what is left.`;
    case "stall":
      return `The page has not changed across ${String(loopLimits.stallAfter)} actions in a row. Stop, and report where it is stuck and what is left.`;
    case "no_effect":
      return `${String(loopLimits.noEffectStop)} presses in a row did nothing. Stop, and report where it is stuck and what is left.`;
  }
  return "Stop, and report how far it got.";
}
