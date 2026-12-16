/**
 * What each billed call served, as a closed code (decision OV4). It is stamped where a call's
 * trace is built and carried to the cost row and the `model.call` span, so cost can be told
 * apart by feature for as long as the ledger is kept, not only while spans are.
 *
 * No code here is ever derived from what a person said (OV18). A code that only runs because
 * of someone's words would put a reading of those words on a row kept 13 months: a safety
 * read, a second reading of age and a crisis turn all look like the work around them. So the
 * safety and second-reading families are written as `decide.message`, and a crisis turn takes
 * `turn.reply`, as its route already does.
 */
import type { DecideFamily, LlmRoute } from "../control-plane/types";

/** A person's turn, by the route it ran on. A crisis turn is `turn.reply`, like any reply. */
const turnWork = [
  "turn.triage",
  "turn.reply",
  "turn.coordinator",
  "turn.vision",
  // Near the ceiling, on the cheaper route the market moves them to.
  "turn.degraded",
] as const;

/** The families in `decideChains`, as quick decisions. Safety and age read as `message`. */
const decideWork = [
  "decide.message",
  "decide.picture",
  "decide.judge",
] as const;

/** A background job, by its worker's kind. `job.code` is the workspace round's coding worker. */
const jobWork = [
  "job.research",
  "job.shopping",
  "job.browser",
  "job.flight",
  "job.connector",
  "job.code",
  // A kind this list does not know yet. It still counts as a job.
  "job.other",
] as const;

const otherWork = [
  "routine",
  "monitor",
  "proactive",
  "judge",
  "memory",
  "compaction",
  "onboarding",
  // A read done ahead of the person's own call, kept for it to take (the speed design's first
  // round, SXS2-S1-2), written on the trace by what starts it. It says a read went ahead, never
  // of what: the kind is on the counts alone, as a tool's name is on its span.
  "speculation",
  // Work with no person behind it: status checks and the deployment's own calls.
  "deployment",
  // A subject the fallback could not name. It should trend to zero.
  "unattributed",
] as const;

export const workCodes = [
  ...turnWork,
  ...decideWork,
  ...jobWork,
  ...otherWork,
] as const;
export type WorkCode = (typeof workCodes)[number];

/**
 * What a cost row's work, model, route and attempt say once a person's share has moved off the
 * fine rows on "delete everything" (decision OV4). It is never stamped on a call.
 */
export const erasedWork = "erased";

const workCodeSet: ReadonlySet<string> = new Set(workCodes);

export function isWorkCode(
  value: string | null | undefined
): value is WorkCode {
  return value !== undefined && value !== null && workCodeSet.has(value);
}

/** The part before the dot. It is what rows kept past 35 days hold. */
export function workFamilyOf(work: string) {
  const dot = work.indexOf(".");
  return dot === -1 ? work : work.slice(0, dot);
}

/** A worker's kind, as its job's code. A kind not on the list is still a job. */
export function workOfWorkerKind(kind: string | undefined): WorkCode {
  const code = `job.${kind ?? "other"}`;
  return isWorkCode(code) ? code : "job.other";
}

/** A person's turn, by the route routing chose for it. */
export function workOfTurnRoute(route: LlmRoute, degraded: boolean): WorkCode {
  if (degraded) return "turn.degraded";
  switch (route) {
    case "triage":
      return "turn.triage";
    case "reply":
      return "turn.reply";
    case "vision":
      return "turn.vision";
    default:
      return "turn.coordinator";
  }
}

/**
 * A quick decision, by its family. The safety read and the second reading of age are asked only
 * because of what someone said, so they are written as the message bundle around them (OV18).
 */
export function workOfDecideFamily(family: DecideFamily | undefined): WorkCode {
  switch (family) {
    case "picture":
      return "decide.picture";
    case "judge":
      return "decide.judge";
    default:
      return "decide.message";
  }
}

/** What a logical route's caller is, when it says nothing else: the browser worker's route. */
export function workOfLogicalRoute(route: string): WorkCode | undefined {
  return route === "browserWorker" ? "job.browser" : undefined;
}

/**
 * The work a cost row says, from what its call carried, or derived when it carried nothing
 * (plan 3.3.1). A code that is not on the list is never written: it becomes `unattributed`,
 * or `deployment` where no person is behind the call.
 */
export function workOfCall(input: {
  /** What the call's trace carried, if anything. Checked against the list here. */
  readonly stamped?: string | undefined;
  readonly route?: string | undefined;
  readonly kind?: string | undefined;
  /** Whether a person is behind this call. */
  readonly hasSubject: boolean;
}): WorkCode {
  if (isWorkCode(input.stamped)) {
    // `unattributed` and `deployment` say who is behind a call. A row with nobody behind it is
    // the deployment's, and a row with someone behind it is never the deployment's own.
    if (input.stamped === "deployment" && input.hasSubject) {
      return "unattributed";
    }
    if (input.stamped === "unattributed" && !input.hasSubject) {
      return "deployment";
    }
    return input.stamped;
  }
  switch (input.route) {
    case "judge":
      return "judge";
    case "memory":
      return "memory";
    case "compaction":
      return "compaction";
    case "triage":
      return input.hasSubject ? "turn.triage" : "deployment";
    case "browserWorker":
      return input.hasSubject ? "job.browser" : "deployment";
    default:
      return input.hasSubject ? "unattributed" : "deployment";
  }
}
