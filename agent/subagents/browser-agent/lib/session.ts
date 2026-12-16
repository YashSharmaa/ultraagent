/**
 * The worker's browser, through the port and nothing else. Every call goes through the market's
 * gated stack, so a kill or a stricter policy reaches the next action of a worker already running.
 * What one browser run has used and seen lives in the worker's session state, keyed by browser.
 */
import { defineState } from "eve/context";
import type { SessionContext } from "eve/context";
import type { QuestionCause } from "@core/browser/commit";
import type { LoopStop } from "@core/browser/loop";
import type { OfferPass } from "@core/browser/offer-pass";
import type { StageOutcome } from "@core/browser/stage";
import type { StandInPage } from "@core/browser/stand-ins";
import type { HeldCounts } from "@core/ports/browser-page";
import type { PageSnapshot } from "@core/ports/browser";
import type { ScreenHolds } from "@core/content-screen/holds";
import type { RunKept } from "@core/content-screen/screen";
import type { ScreenVerdict } from "@core/ports/content-screen";
import { contentScreenConfig } from "@config/settings";
import { createHash } from "node:crypto";
import type { ScreenedRead } from "@agent/lib/messaging/screen";
import { newRun } from "@core/browser/steps";
import { fieldStopReason, stopErrorName } from "@core/browser/step-records";
import type { ToolStopReason } from "@core/browser/step-records";
import type { BrowserRun, PageState, PersonalKind } from "@core/browser/steps";
import {
  BrowserBusyError,
  BrowserFocusMovedError,
  BrowserGoneError,
  BrowserHeldError,
  BrowserOptionMissingError,
  BrowserPacedError,
  BrowserRefusedError,
  fieldBlockOf,
  pageTimeoutCode,
  refusedHostOf,
  stepFailedCode,
} from "@core/ports/browser";
import type { FieldBlock } from "@core/ports/browser";
import {
  ApprovalRequiredError,
  EmptyChainError,
  PortDeniedError,
  PortError,
} from "@core/ports/common";
import type { BrowserRunStop } from "@core/telemetry/counters";
import { setBrowserHolder } from "@db/services/browsers";
import { traceMetric } from "@agent/lib/messaging/trace";
import { takeOverWaited } from "@agent/lib/live/watch";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { turnStack } from "@agent/lib/turn-stack";
import { requireWorkerScope } from "./access";
import { forgetDetails } from "./known-details";
import { browserNote } from "./notes";
import { requireOwnedBrowserSession } from "./owned-browser";

type WorkerContext = Pick<SessionContext, "session"> & {
  readonly callId?: string;
  readonly abortSignal?: AbortSignal;
};

/**
 * What a details question that covers the final press named beside the total: the page's fees, its
 * change and cancel terms and a charge that comes later, each as code read them, empty where the
 * page named none (C3F5). The final press goes on that yes only while the page shows the same.
 */
export interface ShownBeside {
  readonly fees: string;
  readonly terms: string;
  readonly repeat: string;
  /**
   * Every line of the order the question was asked over (BW54, BW61, `orderBoundOf`), bound and
   * never named. A run kept by an older worker has none: a page that shows any then asks again.
   */
  readonly order?: string | undefined;
}

/**
 * How a site was reached (BW46, BW51): by which act, and every site its journey went through, first
 * to last, in order (a site met twice in a row once).
 */
export interface FollowedHow {
  readonly site: string;
  readonly act: string;
  readonly through: readonly string[];
}

/**
 * A run in transit (BW51): the worker made an act that was allowed to leave, and has not looked at
 * the browser since. `act` is the adapter's count of that act, so its journey is never read as the
 * next one's; `how` is the act's kind, for the record. Cleared at the worker's next call.
 */
export interface Transit {
  readonly act: number;
  readonly how: string;
}

export interface RunState extends BrowserRun {
  readonly last?: PageState | undefined;
  /** When the last step ended, so time spent waiting on them is not time the browser used. */
  readonly lastStepAt?: number | undefined;
  /** Which of their details they said yes to giving each site, this run. */
  readonly shared: Readonly<Record<string, readonly PersonalKind[]>>;
  /** A confirm a press raised that commits them, by the ref pressed: asked about with its words. */
  readonly confirms: Readonly<Record<string, string>>;
  /** The one-line notes the model kept of its progress, newest last. */
  readonly memory: readonly string[];
  /** The fingerprint of the last reading the model was shown in full. */
  readonly shownFingerprint?: string | undefined;
  /**
   * A yes to sharing their details that also covered the final press, on this site at this total,
   * for what the summary showed booked when they were asked (BA-SLOT-BIND).
   */
  readonly bookAt?:
    | {
        readonly site: string;
        readonly total: string;
        readonly booked?: readonly string[] | undefined;
        /**
         * The content screen's hold the session already stood under when they were asked, said
         * in that question (BRF8): their yes was given knowing it, so it is not an earlier yes.
         */
        readonly heldWhenAsked?: ScreenHolds["reason"];
        /**
         * The pages of this run the screen's second reading had let words of through when they were
         * asked (`releasedPages`, SRH27): a page released since that is not one of them makes their
         * yes an earlier yes, so the final press asks again (L3). The page they were asked on, read
         * again, is no new page. A run kept before has none, which reads as none.
         */
        readonly releasedPagesWhenAsked?: readonly string[] | undefined;
        /**
         * The fees, terms and later charge the question named (C3F5). A run kept by an older
         * worker has none, which reads as none named: a page that shows any then asks again.
         */
        readonly shown?: ShownBeside | undefined;
      }
    | undefined;
  /** What each details question named beside its total, by its call, for its yes (C3F5). */
  readonly shownAsked?: Readonly<Record<string, ShownBeside>> | undefined;
  /**
   * The pages (an address's origin and path) of this run the screen's second reading let words of
   * through (SRH27): a yes asked before one of them was first released covers no press (L3). Only
   * ever grows, to the last 32.
   */
  readonly releasedPages?: readonly string[] | undefined;
  /** The screen's hold each details question was asked under and said, by its call (BRF8). */
  readonly screenAsked?:
    | Readonly<Record<string, NonNullable<ScreenHolds["reason"]>>>
    | undefined;
  /** What each details question named as booked, by its call, for its yes (BA-SLOT-BIND). */
  readonly slotsAsked?: Readonly<Record<string, readonly string[]>> | undefined;
  /**
   * Each question this run asked, by its call, with why (BA-QUESTION-CAUSE), and the presses it
   * asked about, as site and button, so one asked again is told apart.
   */
  readonly questions?: Readonly<Record<string, QuestionCause>> | undefined;
  readonly askedPresses?: readonly string[] | undefined;
  /**
   * The calls whose press was asked about though nothing reads it as committing by its name, what
   * is beside it or where it goes (C3): their question says it may commit them, never that it does.
   */
  readonly unnamedAsks?: readonly string[] | undefined;
  /** The cause `actGate` read for a press it would ask about, until its call is asked whole. */
  readonly pendingQuestion?:
    | {
        readonly callId: string;
        readonly cause: QuestionCause;
        readonly press: string;
        /** It commits them by what it is, an account action or a confirm it raised (C3). */
        readonly named?: boolean | undefined;
      }
    | undefined;
  /** Sites where made-up stand-ins went in for their details, to reach the total (decision WQ3). */
  readonly standIns?: readonly string[] | undefined;
  /**
   * Every field that took a stand-in, per site and page, and the press that left that page, so
   * their details go into each one of them, and are read back, before a yes covers the final
   * press (audit of wave 3c, VA3). `swapped` is set once their details are in and read back.
   */
  readonly standInPages?:
    | Readonly<Record<string, readonly StandInPage[]>>
    | undefined;
  /**
   * A yes to their details and the final press at this total, given while stand-ins were on the
   * page: it becomes `bookAt` only once the page shows their real details and that total (WQ3).
   */
  readonly bookPending?:
    | {
        readonly site: string;
        readonly total: string;
        readonly booked?: readonly string[] | undefined;
        readonly heldWhenAsked?: ScreenHolds["reason"];
        readonly releasedPagesWhenAsked?: readonly string[] | undefined;
        readonly shown?: ShownBeside | undefined;
      }
    | undefined;
  /**
   * They pressed something that commits while they held the browser (plan 3.10), so `actGate`
   * refuses every press that commits for the rest of this run.
   */
  readonly personCommitted?: boolean | undefined;
  /** Whether the task's own words were read for the booking budget, so they are read once a run. */
  readonly taskRead?: boolean | undefined;
  /**
   * Where a booking got to, read by code off this run's pages and its one bound press (decision
   * VC2), and the evidence id it was last kept under, so an unchanged stage is not kept again.
   */
  readonly stage?: StageOutcome | undefined;
  readonly stageKept?: string | undefined;
  /** The stores and kinds of page whose fine print this run has checked (decision FP5). */
  readonly finePrintChecked?: readonly string[] | undefined;
  /** The milestones whose picture went by itself, and the readings they showed (decision VS1). */
  readonly milestones?: readonly string[] | undefined;
  readonly milestonePages?: readonly string[] | undefined;
  /**
   * The readings of milestones whose picture was held, neither taken nor sent, while the job was in
   * no booking flow (decision PCM5, PCM17): held, never recorded as shown.
   */
  readonly milestonesHeld?: readonly string[] | undefined;
  /**
   * Their yes to our own offer that started this job, read once (decision RR4): null when the job
   * holds none. And the sellers' sites a covered press led to, for a flight's pass.
   */
  readonly offerPass?: OfferPass | null | undefined;
  readonly passSites?: readonly string[] | undefined;
  /**
   * The sites a press of the page's own link or button took the browser on to (BW30), each once:
   * the job's site record beside its first site. They widen nothing: no address is typed to one,
   * and no yes covers one, as `passSites` alone does (QZ2).
   */
  readonly followedSites?: readonly string[] | undefined;
  /**
   * How each of `followedSites` was reached (BW46): the act whose own navigation landed there, and
   * the sites its chain of redirects went through, first to last.
   */
  readonly followedHow?: readonly FollowedHow[] | undefined;
  /**
   * Where the start address was sent and where its own redirects landed it (BW46), when that is
   * another site: the job's site is the landing; the first is the site their words named.
   */
  readonly startedFrom?: FollowedHow | undefined;
  /** Set from an act allowed to leave until the worker next looks (BW51). */
  readonly transit?: Transit | undefined;
  /**
   * The last page the check of where the browser stands passed (BW40), by its address: where a page
   * sends the browser elsewhere by itself and back does not return it, it is reopened by this.
   */
  readonly proven?: string | undefined;
  /**
   * Whether this job's own request is a direct ask to go to the step before payment (W28, ruling
   * K9), read once a run by code and the decision model together; unread until a press needs it.
   */
  readonly directAsk?: boolean | undefined;
  /**
   * Sites whose error page this run has seen, so the next one after its one Reload is said as the
   * site not serving the browser, and sites whose block or error page already went as a picture
   * (decision RR1).
   */
  readonly erroredSites?: readonly string[] | undefined;
  readonly refusalShown?: readonly string[] | undefined;
  /**
   * What the request policy held in this browser so far, as its last reading said: counts only,
   * counted when the run ends, so a run that ended on an error page says whether the policy held
   * anything of the page's (W26). None where the policy is off.
   */
  readonly held?: HeldCounts | undefined;
  /** How each cookie box closed in this run was settled, counted when the run ends (W19). */
  readonly cookieChoices?:
    | NonNullable<PageSnapshot["cookieChoices"]>
    | undefined;
  /**
   * Sites where cash on delivery was chosen this run, where the money last mile is open (N5,
   * decision FN5): the order's question then names it, and its yes is bound to it.
   */
  readonly cashOnDelivery?: readonly string[] | undefined;
  /**
   * The change and cancel terms the last page of each site this run acted on stated, so a
   * booking's question names a fare's terms read before its final page (FL-03, decision KF1).
   */
  readonly termsSeen?: Readonly<Record<string, string>> | undefined;
  /**
   * What a press's question says of a booking that differs from what they asked, by its call
   * (the action guard, decision KF3): the party, day or time asked and shown, and nothing else.
   */
  readonly goalNotes?: Readonly<Record<string, string>> | undefined;
  /**
   * Where a press their yes bound was stopped going, by its press (`pressKeyOf`): the site the
   * page sent it to where it stated none, which its next question names and its next yes is bound
   * to (BW54).
   */
  readonly pressWent?: Readonly<Record<string, string>> | undefined;
  /**
   * A press whose earlier yes no longer covers it, by its press, and why: the order changed, or
   * where it goes did. Its next question says so once (BW54).
   */
  readonly rebound?:
    | Readonly<Record<string, "items" | "destination">>
    | undefined;
  /**
   * Each move nobody caused that took the browser from a page of this job's to a site it does not
   * know, by that page's address and the site (BW57): the second such move from the same page to
   * the same site is never answered by taking the browser back again.
   */
  readonly sentOn?:
    | readonly { readonly from: string; readonly to: string }[]
    | undefined;
  /** The loop's own stop, once it told the model to stop, for the run's end count (BA-COUNTS). */
  readonly stopped?: LoopStop | undefined;
  /** Why a press's confirmation was not read whole, where one was not (BA-LINES-FIELD sets it). */
  readonly confirmSkipped?:
    | "too_long"
    | "added_too_long"
    | "screen_held"
    | undefined;
}

/** The pages of a site that took stand-ins, this run (VA3). */
export function standInPagesOf(run: RunState, site: string) {
  return run.standInPages?.[site] ?? [];
}

/** Whether any field on this site still holds a stand-in, as far as the run knows (VA3). */
export function standInsLeft(run: RunState, site: string) {
  return standInPagesOf(run, site).some((page) => page.swapped !== true);
}

/**
 * Whether any field that took a stand-in, on any site, in any of this worker's browser runs, still
 * holds one (recheck of VA3, decision VB3). A booking's checkout is often on another site, in a
 * payment frame or past a redirect, so a press that commits is refused anywhere while one is left.
 */
export function standInsLeftAnywhere() {
  return Object.values(runs.get()).some((run) =>
    Object.values(run.standInPages ?? {}).some((pages) =>
      pages.some((page) => page.swapped !== true)
    )
  );
}

/**
 * The milestones whose picture went by itself in any of this worker's browser runs (VS1): a job
 * that opens a second browser on the same store does not send the same page again.
 */
export function milestonesShownAnywhere() {
  return new Set(
    Object.values(runs.get()).flatMap((run) => run.milestones ?? [])
  );
}

/** A run's state when it has none yet. */
function freshRun(site?: string): RunState {
  return { ...newRun(Date.now()), site, shared: {}, confirms: {}, memory: [] };
}

const runs = defineState<Record<string, RunState>>(
  "worker.browser.runs",
  () => ({})
);

export function runOf(sessionId: string): RunState {
  // A run kept by an older worker has none of the fields this one added.
  const found:
    | (Omit<RunState, "confirms" | "memory" | "loop"> &
        Partial<Pick<RunState, "confirms" | "memory" | "loop">>)
    | undefined = runs.get()[sessionId];
  if (!found) return freshRun();
  const fresh = freshRun();
  return {
    ...found,
    confirms: found.confirms ?? fresh.confirms,
    memory: found.memory ?? fresh.memory,
    loop: found.loop ?? fresh.loop,
  };
}

export function updateRun(
  sessionId: string,
  change: (run: RunState) => RunState
) {
  runs.update((current) => ({
    ...current,
    [sessionId]: change(runOf(sessionId)),
  }));
}

/** They answered a question: what the wait took is given back to the run's 90 seconds. */
export function resumeAfterAsking(sessionId: string) {
  const now = Date.now();
  updateRun(sessionId, (run) => ({
    ...run,
    startedAt: run.startedAt + Math.max(0, now - (run.lastStepAt ?? now)),
    lastStepAt: now,
  }));
}

export function startRun(
  sessionId: string,
  site: string | undefined,
  /** Where the start address was sent, where it landed is `site` (BW46). */
  startedFrom?: FollowedHow
) {
  keptReads.delete(sessionId);
  runKepts.delete(sessionId);
  runs.update((current) => ({
    ...current,
    [sessionId]:
      startedFrom === undefined
        ? freshRun(site)
        : { ...freshRun(site), startedFrom },
  }));
}

/**
 * One count for each run that ends, and what it used (BA-COUNTS, decision IN18): why it ended, how
 * far a booking got, whether it had the booking budget, and its model calls, actions and refuted
 * presses. Codes and counts only: never a site, a page or a word of the task.
 */
function noteRunEnded(run: RunState, market: string | undefined) {
  const outcome: BrowserRunStop = run.stopped ?? "finished";
  traceMetric("browser.run", 1, {
    market,
    outcome,
    stage: run.stage?.stage ?? "none",
    state: run.loop.booking ? "booking" : "browsing",
    kind: run.confirmSkipped,
  });
  for (const [kind, value] of [
    ["model_calls", run.loop.calls],
    ["actions", run.steps],
    ["refuted", run.refuted],
  ] as const) {
    traceMetric("browser.run_steps", value, { market, kind, outcome });
  }
  // Where the request policy was on: what it held, and the sites that showed an error page (W26).
  if (run.held !== undefined) {
    for (const [kind, value] of [
      [
        "held_requests",
        run.held.subresource + run.held.popup + run.held.websocket,
      ],
      ["held_sites", run.held.sites],
      ["error_sites", run.erroredSites?.length ?? 0],
    ] as const) {
      traceMetric("browser.run_steps", value, { market, kind, outcome });
    }
  }
  // The cookie boxes the run settled, by the choice made (W19): counts only.
  for (const choice of ["rejected", "necessary_only", "accepted"] as const) {
    const value = (run.cookieChoices ?? []).filter(
      (made) => made === choice
    ).length;
    if (value > 0) {
      traceMetric("browser.run_steps", value, {
        market,
        kind: `cookie_${choice}`,
        outcome,
      });
    }
  }
}

/**
 * Each run's last read through the boundary, by a digest of the very text the screen read (SCW1;
 * `readOnce` in `reading.ts` keeps and finds it). In this process only: after a restart the words
 * are read again, which costs a read and never lets them through unread (risk R4). A run that ends
 * or starts afresh takes its read with it (SCX4), so no later run of the same browser finds it.
 */
const keptReads = new Map<
  string,
  { readonly digest: string; readonly read: ScreenedRead }
>();
const keptReadsMost = 500;

/** The run's kept read, where the screen already read these very words. */
export function keptReadOf(sessionId: string, digest: string) {
  const kept = keptReads.get(sessionId);
  return kept?.digest === digest ? kept.read : undefined;
}

/** Keep the run's read of these words, the newest run last, the oldest let go past the most. */
export function keepRead(
  sessionId: string,
  digest: string,
  read: ScreenedRead
) {
  keptReads.delete(sessionId);
  keptReads.set(sessionId, { digest, read });
  while (keptReads.size > keptReadsMost) {
    const oldest = keptReads.keys().next().value;
    if (oldest === undefined) break;
    keptReads.delete(oldest);
  }
}

/**
 * Each run's own kept verdicts and answers (BW81): the guard's verdict on the exact words of a
 * window, a sentence or a part, and the decision layer's answer about a hold the guard could not
 * place, so a run that reads the same words again does not send them again. One per run, never
 * shared across people or runs; kept by a digest of the words alone (decision G7V3), at most
 * `runKeptEntries` of each, the oldest going first, and gone when the run ends or starts afresh.
 * In this process only: after a restart the words are read again.
 */
const runKepts = new Map<string, RunKept>();

/** A digest of a key, so no word of a page stays in the process after its read (G7V3). */
function keyDigest(key: string) {
  return createHash("sha256").update(key).digest("hex");
}

/** A map of at most `most` entries by digest, the oldest let go first. */
function bounded<T>(most: number) {
  const entries = new Map<string, T>();
  return {
    get: (key: string) => entries.get(keyDigest(key)),
    set: (key: string, value: T) => {
      const digest = keyDigest(key);
      entries.delete(digest);
      entries.set(digest, value);
      while (entries.size > most) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    size: () => entries.size,
  };
}

/** The run's own kept verdicts and answers, made on its first read (BW81). */
export function runKeptOf(sessionId: string): RunKept {
  const found = runKepts.get(sessionId);
  if (found !== undefined) return found;
  const most = contentScreenConfig.runKeptEntries;
  const made: RunKept = {
    verdicts: bounded<ScreenVerdict>(most),
    placings: bounded<boolean>(most),
    // The line parts this run read whole and clean, by their words in order (SRH22).
    wholeClean: bounded<boolean>(most),
  };
  runKepts.set(sessionId, made);
  // As many runs as reads are kept for (`keptReadsMost`), the oldest let go first.
  while (runKepts.size > keptReadsMost) {
    const oldest = runKepts.keys().next().value;
    if (oldest === undefined) break;
    runKepts.delete(oldest);
  }
  return made;
}

export function endRun(sessionId: string, market?: string) {
  keptReads.delete(sessionId);
  forgetDetails(sessionId);
  runKepts.delete(sessionId);
  if (Object.hasOwn(runs.get(), sessionId)) {
    noteRunEnded(runOf(sessionId), market);
  }
  runs.update((current) => {
    const { [sessionId]: _ended, ...rest } = current;
    return rest;
  });
}

/** Said to the model when the market cannot browse right now. No vendor, no code. */
class BrowsingUnavailableError extends Error {
  constructor() {
    super("Browser work is not available where this person is right now.");
    this.name = "BrowsingUnavailableError";
  }
}

/**
 * A step a browser tool would not take, in words the model acts on, with why as a code its call's
 * span carries (BW23): by the error's name, which eve keeps beside the call and the model never
 * reads.
 */
export function refusedStep(why: string, code: ToolStopReason) {
  const error = new Error(why);
  error.name = stopErrorName(code);
  return error;
}

/** Why the browser service let a call down, by its port's code, for the call's span. */
function serviceReasonOf(cause: PortError): ToolStopReason {
  if (cause.code === "browser.pod_unreachable") return "service_unreachable";
  return "service_failed";
}

/** Each field block's note: what to try next, in the registry's words (BW27). */
const fieldNotes = {
  hidden: "note/browser.field.hidden",
  disabled: "note/browser.field.disabled",
  read_only: "note/browser.field.read-only",
  covered: "note/browser.field.covered",
  detached: "note/browser.field.detached",
  unstable: "note/browser.field.unstable",
  not_a_field: "note/browser.field.not-a-field",
  not_set: "note/browser.field.not-set",
} as const satisfies Record<FieldBlock, `note/browser.${string}`>;

/**
 * A field that took nothing, a choice the list did not have, a key whose focus moved, or a wait
 * on the page that ran out, in words the model acts on and a code for its call's span, whether the
 * adapter ran in this process or across the browser service's wire, by the port's code alone
 * (BW27). Never "the browser service failed that call" where our own code knows why.
 */
async function wordedStepError(
  cause: unknown,
  context: WorkerContext | undefined
): Promise<Error | undefined> {
  const block = fieldBlockOf(cause);
  if (block !== undefined) {
    return refusedStep(
      await browserNote(context, fieldNotes[block]),
      fieldStopReason(block)
    );
  }
  if (!(cause instanceof PortError)) return undefined;
  // A missing option by its count and refs alone, never a word of the page's (BW34): the rows'
  // and the options' words reach the model only through the screened reading.
  if (cause.code === "browser.option_missing") {
    const missing =
      cause instanceof BrowserOptionMissingError
        ? cause
        : BrowserOptionMissingError.fromWords(cause.message);
    return refusedStep(
      missing.refs.length > 0
        ? await browserNote(context, "note/browser.option-missing.rows", {
            count: missing.count,
            refs: missing.refs.join(","),
          })
        : await browserNote(context, "note/browser.option-missing", {
            count: missing.count,
          }),
      "option_missing"
    );
  }
  // One key a press sends is worded as that key, which went nowhere; text typed key by key as the
  // keyed fill it was, which the key guard stopped (BW70, BW38).
  if (cause.code === "browser.focus_moved") {
    const moved =
      cause instanceof BrowserFocusMovedError
        ? cause
        : BrowserFocusMovedError.fromWords(cause.message);
    return refusedStep(
      await browserNote(
        context,
        moved.step === "key"
          ? "note/browser.focus-moved.key"
          : "note/browser.focus-moved"
      ),
      "focus_moved"
    );
  }
  if (cause.code === stepFailedCode) {
    return refusedStep(
      await browserNote(context, "note/browser.step-failed"),
      "step_failed"
    );
  }
  if (cause.code === pageTimeoutCode) {
    return refusedStep(
      await browserNote(context, "note/browser.page-timeout"),
      "page_timeout"
    );
  }
  return undefined;
}

/** What a port error means to the model, in words it can act on, and why, for its call's span. */
function wordedBrowserError(cause: unknown): Error {
  if (
    cause instanceof PortDeniedError ||
    cause instanceof EmptyChainError ||
    cause instanceof ApprovalRequiredError ||
    (cause instanceof PortError && cause.code === "spend.ceiling")
  ) {
    return new BrowsingUnavailableError();
  }
  if (cause instanceof BrowserGoneError) {
    return refusedStep(
      "That browser has closed. Create a new one if the work still needs it.",
      "browser_gone"
    );
  }
  if (cause instanceof BrowserBusyError) {
    return refusedStep(
      "No browser is free right now. Say so, and stop: nothing was started.",
      "service_busy"
    );
  }
  if (cause instanceof BrowserRefusedError) {
    return refusedStep(
      cause.message,
      cause instanceof BrowserPacedError ? "paced" : "request_policy"
    );
  }
  if (cause instanceof BrowserHeldError) {
    return refusedStep(
      "They have this browser now. Do nothing with it until hand_to_person returns.",
      "person_holds"
    );
  }
  // The port's own error goes on as it is, its name the service's code (`browser.pod_failed`, a
  // step the service could not finish; `browser.pod_unreachable`, one it never answered).
  if (cause instanceof PortError && cause.name === "PortError") {
    cause.name = stopErrorName(serviceReasonOf(cause));
    return cause;
  }
  return cause instanceof Error ? cause : new Error("The browser failed.");
}

/** The port for this worker's market, with who it is for checked first. */
export async function workerBrowser(context: WorkerContext) {
  const scope = await requireWorkerScope(context);
  const { stack, ctl, routing } = await turnStack(context);
  return {
    scope,
    port: stack.browser,
    stack,
    routing,
    ctl: ctl(context.abortSignal),
  };
}

/** Said to the model when the person holds the browser now. Nothing is read or pressed. */
class BrowserWithPersonError extends Error {
  constructor() {
    super(
      "They have this browser now. Do nothing with it until hand_to_person returns."
    );
    this.name = "BrowserWithPersonError";
  }
}

/** Whether a call failed because the person holds the browser now, so nothing is asked. */
export function heldByPerson(cause: unknown): cause is BrowserWithPersonError {
  return cause instanceof BrowserWithPersonError;
}

/**
 * The same, for one browser this worker owns, while the agent holds it. The third of the three
 * stops (plan 3.5): while the person holds it, this refuses before the port is asked, whatever
 * the adapter would say.
 */
export async function ownedBrowser(context: WorkerContext, sessionId: string) {
  const opened = await workerBrowser(context);
  const record = await requireOwnedBrowserSession(opened.scope, sessionId);
  if (record.heldBy === "person") {
    // A take-over from a watch: waited out a short while, then taken back by this very step, with
    // what they pressed while it was theirs (decision SW3). Anything else is theirs until they say.
    const back = await takeOverWaited(sessionId, async () => {
      await opened.port.control(sessionId, "agent", opened.ctl);
      await setBrowserHolder(sessionId, "agent");
    }).catch(() => undefined);
    if (!back) throw new BrowserWithPersonError();
    resumeAfterAsking(sessionId);
    if (back.personCommitted) {
      updateRun(sessionId, (run) => ({ ...run, personCommitted: true }));
    }
  }
  return opened;
}

/** One browser this worker owns, whoever holds it: for `hand_to_person` alone. */
export async function handedBrowser(context: WorkerContext, sessionId: string) {
  const opened = await workerBrowser(context);
  await requireOwnedBrowserSession(opened.scope, sessionId);
  return opened;
}

/**
 * A site that refused the browser, kept on the job as code read it off the port's error, so the
 * person is told in fixed words with the link, whatever the worker's own summary says (MS10).
 * The link is the site's front page: the host the gate already let the browser try, and no
 * address a page or a model wrote.
 */
async function keepRefusal(context: WorkerContext, host: string) {
  try {
    await recordEvidence(context, {
      id: `refused-${host}`,
      kind: "refused",
      source: "browser_refused",
      url: `https://${host}/`,
      text: host,
    });
  } catch {
    // The worker still has the words; only the fixed line is lost.
  }
}

/**
 * A site's budget that kept the browser away, kept on the job as code read it off the gate's
 * error (`browser_paced`): whose limit it was and the minutes left, with the site's front page.
 * A navigate and a browser's start address alike (CO-1, CO-4).
 */
async function keepPaced(context: WorkerContext, paced: BrowserPacedError) {
  try {
    await recordEvidence(context, {
      id: `paced-${paced.host}-${paced.by}`,
      kind: "refused",
      source: "browser_paced",
      url: `https://${paced.host}/`,
      text: JSON.stringify({
        site: paced.host,
        by: paced.by,
        minutes: Math.min(60, Math.max(1, Math.ceil(paced.retryInMs / 60_000))),
      }),
    });
  } catch {
    // The worker still has the words; only the fixed line is lost.
  }
}

/**
 * Run browser work, and put what went wrong in words the model can act on. With the worker's
 * context, a site's refusal is also kept on the job for the person's result. A site that drops a
 * browser already open is opened once more in a new one (decision BR2): only opening a browser
 * tries a hosted one where the market allows it, and a page of that site read afterwards takes
 * the refusal back off the result (`refusedSites`).
 */
export async function browserWork<T>(
  work: () => Promise<T>,
  context?: WorkerContext,
  options: { readonly opening?: boolean } = {}
): Promise<T> {
  try {
    return await work();
  } catch (cause) {
    const refused = refusedHostOf(cause);
    if (refused !== undefined && context !== undefined) {
      await keepRefusal(context, refused);
    }
    if (cause instanceof BrowserPacedError && context !== undefined) {
      await keepPaced(context, cause);
    }
    if (refused !== undefined && options.opening !== true) {
      const dropped = new Error(
        `${refused} dropped this browser's connection, so nothing was done there. Open a new browser on that page once, with manage_browsers create and its start_url: where this market allows it, another browser tries it. If that is refused too, tell them the site refused the browser and give them the link.`,
        { cause }
      );
      dropped.name = stopErrorName("site_refused");
      throw dropped;
    }
    throw (await wordedStepError(cause, context)) ?? wordedBrowserError(cause);
  }
}
