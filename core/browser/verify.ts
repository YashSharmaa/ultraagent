/**
 * Whether an action did what it was for, and if not, why (wave 3c L). Pure: the adapter supplies
 * what it saw and heard, and this decides.
 *
 * Proof never comes through the channel that acted. A press is delivered as input, so the press
 * landing on its element proves nothing; what counts is what the page then shows (the see
 * channel: the reading, the address, the words expected) or what it sent (the hear channel: a
 * write to the page's own site and how the site answered). A write the site took counts even when
 * the page looks just the same, which is exactly the submit that looks refuted and gets pressed a
 * second time.
 *
 * Every verdict that is not a confirmation names one cause, and each cause has one answer:
 * - `dropped`: the press never reached the element. Go up the ladder (`ladder.ts`).
 * - `missed`: it reached the element and nothing was seen. Read again on the next see channel.
 * - `state`: the page is in the way (covered, disabled, off screen, or the site said no). Scroll,
 *   dismiss or fix the form first. Not counted towards looking at pixels.
 * - `race`: the page or the site has not finished answering. Read again after a wider wait, and
 *   never press again on that account.
 *
 * The idea is a reference coding harness's diagnosis table and its rule against verifying through
 * the acting channel; nothing is copied.
 */
import { mayHaveDelivered } from "@core/ports/browser";
import type {
  Heard,
  HeardRequest,
  PageSnapshot,
  RungTried,
} from "@core/ports/browser";
import { railActionOf } from "./commit";
import { hostOfAddress, siteOf } from "./domains";

export type Verification = "confirmed" | "refuted" | "inconclusive";

const causes = ["dropped", "missed", "state", "race"] as const;
export type Cause = (typeof causes)[number];

/** What proved a confirmation: the words or address expected, the page changing, or the site. */
type Proof = "expect" | "page" | "hear";

export interface PageState {
  readonly url: string;
  readonly fingerprint: string;
}

interface Expectation {
  /** Words the page should show afterwards. */
  readonly text?: string | undefined;
  /** Part of the address it should be at afterwards. */
  readonly urlIncludes?: string | undefined;
}

/** What is in the way of the element itself, from the adapter's reading of it. */
type Blocked = "covered" | "disabled" | "offscreen";

export interface VerifyInput {
  readonly before: PageState;
  readonly after: PageState;
  readonly afterText: string;
  /**
   * The page's words before the action. With them, an expectation the page already met before is
   * no proof on its own: only a change, or the site, says the action did anything.
   */
  readonly beforeText?: string | undefined;
  readonly navigated: boolean;
  readonly targetStillThere: boolean;
  readonly expect?: Expectation | undefined;
  /** What the page sent and logged since the mark. Without it, the page alone decides. */
  readonly heard?: Heard | undefined;
  /** The host of what was acted on, such as a booking widget's frame. The page's own counts too. */
  readonly actedHost?: string | undefined;
  /** For a press: each rung of the ladder tried and how it went. */
  readonly rungs?: readonly RungTried[] | undefined;
  readonly blocked?: Blocked | undefined;
  /** The page was still drawing or loading when it was read afterwards. */
  readonly stillLoading?: boolean | undefined;
  /**
   * The words of the button a bound yes covered, when this press commits them. Such a press always
   * has an expectation, derived from it (`commitShows`): the page must change, newly show a
   * confirmation or reference, and show no error. An error the page newly shows refutes it,
   * whatever the site answered (decision VB1).
   */
  readonly commits?: string | undefined;
  /**
   * For a press that commits them: what the decision layer read off the page it left (decision
   * VC1). Only `succeeded` can confirm it; left out, a failed call and a late one are `unclear`.
   */
  readonly confirmation?: Confirmation | undefined;
  /** The page newly shows an alert since the press: a native alert, or a region marked one. */
  readonly alerted?: boolean | undefined;
}

/** What the decision layer said of the page a bound press left (`confirmationQuestion`). */
export type Confirmation = "succeeded" | "failed" | "unclear";

export interface Verdict {
  readonly verification: Verification;
  /** Set on every verdict that is not a confirmation. */
  readonly cause?: Cause | undefined;
  readonly proof?: Proof | undefined;
  /** The status the site answered a write with, when one decided it. */
  readonly status?: number | undefined;
  /** Errors the page logged or threw after the action, counted. */
  readonly pageErrors?: number | undefined;
  /** A press that commits them, after which the page newly shows an error or that it is gone. */
  readonly failed?: true | undefined;
  /**
   * A press that commits them that nothing positively confirmed (decision VC1). It leaves no
   * receipt, is never pressed again, and the worker says it could not confirm it went through.
   */
  readonly unconfirmed?: true | undefined;
}

/**
 * Words a page shows when what was pressed did not go through: an error, a time or item gone,
 * a card declined. Only words that were not on the page before the press count.
 */
const failureWords =
  /\b(?:no longer available|not available|unavailable|sold out|fully booked|(?:payment|booking|order|reservation|transaction) (?:has |was )?(?:failed|declined|unsuccessful|not completed)|failed|declined|went wrong|try again|could ?n[o']t be (?:completed|processed|booked|confirmed|made)|unable to (?:complete|process|book|confirm|reserve)|an error|error (?:occurred|has occurred)|has expired|session expired|sorry)\b/iu;

/** Words that say what a commit press was for is done, by what it was for. */
const doneWords = {
  booked:
    /\b(?:booking (?:is )?confirmed|reservation (?:is )?confirmed|confirmed|booked|you(?:'re| are) all set|see you)\b/iu,
  paid: /\b(?:payment (?:received|successful|complete[d]?)|paid|order (?:placed|confirmed|received)|thanks? (?:you )?for your (?:order|purchase|payment)|confirmed)\b/iu,
  cancelled: /\b(?:cancell?ed|deleted|removed)\b/iu,
  sent: /\b(?:sent|posted|published|delivered)\b/iu,
} as const satisfies Readonly<Record<string, RegExp>>;
/** Done, whatever it was for, in the launch markets' languages and the ones the commit lists read. */
const doneAny =
  /\b(?:confirmed|thanks? (?:you )?for your|you(?:'re| are) all set|(?:is|was|been|now) complete[d]?|completed|successful(?:ly)?|danke für|vielen dank|bestätigt|gebucht|merci pour|confirmée?|réservée?|gracias por|confirmad[ao]|grazie per|confermat[ao]|bedankt voor|bevestigd)\b|ありがとう|完了しました|谢谢|已确认|धन्यवाद/iu;
/** Words that say it is not done yet, which no confirmation word beside them outweighs. */
const notDoneWords =
  /\b(?:not (?:yet )?(?:been )?(?:confirmed|booked|complete[d]?|paid|placed|sent)|pending|awaiting|on hold|to complete your|complete your|finish your)\b/iu;
/** A reference the site gives a done booking or order, with its number. */
const referenceWords =
  /\b(?:ref(?:erence)?|confirmation|booking|order|reservation|pnr|itinerary)\s*(?:no\.?|number|#|id|code)?\s*(?:is\s+)?[:#]?\s*[a-z]{0,4}[-]?\d[a-z0-9-]{2,}\b/iu;

/** Whether a line reads as failed or not done yet, to pick what to quote of a page (VC1). */
export function saysNotDone(line: string) {
  return failureWords.test(line) || notDoneWords.test(line);
}

/** The matches of a pattern in a text, lower-cased. The global copy is made per call. */
function matchesOf(pattern: RegExp, text: string): Set<string> {
  const every = new RegExp(pattern.source, `${pattern.flags}g`);
  return new Set(
    [...text.matchAll(every)].map((match) => match[0].toLowerCase())
  );
}

/** Whether the text after shows a match of the pattern the text before did not. */
function newlyShows(pattern: RegExp, beforeText: string, afterText: string) {
  const before = matchesOf(pattern, beforeText);
  return [...matchesOf(pattern, afterText)].some((match) => !before.has(match));
}

/**
 * What a page shows after a commit press, against the page before it: an error or something gone
 * (`failed`), what it was for done or a reference (`done`), both, or neither. Only what is newly
 * on the page counts, so a review page's own "Confirmation will be emailed" proves nothing.
 */
export function commitShows(
  button: string,
  beforeText: string,
  afterText: string
) {
  const action = railActionOf(button);
  // Any word of it done, whatever "pending" beside it says: a page that says it was paid and asks
  // to complete a profile is never read as one that is not done yet (QY1).
  const claimed =
    (action !== undefined &&
      newlyShows(doneWords[action], beforeText, afterText)) ||
    newlyShows(doneAny, beforeText, afterText) ||
    newlyShows(referenceWords, beforeText, afterText);
  return {
    failed: newlyShows(failureWords, beforeText, afterText),
    done: claimed && !newlyShows(notDoneWords, beforeText, afterText),
    claimed,
  };
}

const reads: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * The writes that speak for the action: a document load or a script's request that is not a
 * read, to the page's own site or the acted-on frame's. A picture, a beacon or a ping says
 * nothing, and neither does another site's tracker or the site's own telemetry.
 */
export function writesOf(
  heard: Heard,
  hosts: readonly (string | undefined)[]
): readonly HeardRequest[] {
  const sites = new Set(
    hosts.flatMap((host) =>
      host === undefined || host === "" ? [] : [siteOf(host)]
    )
  );
  return heard.requests.filter(
    (request) =>
      request.kind !== "other" &&
      request.role !== "telemetry" &&
      !reads.has(request.method) &&
      sites.has(siteOf(request.host))
  );
}

/** Taken: 2xx, or a redirect, which is how a form post says it worked. */
const took = (status: number) => status >= 200 && status < 400;

/** What the hear channel says on its own, when it says anything. */
function byHearing(writes: readonly HeardRequest[]): Verdict | undefined {
  if (writes.length === 0) return undefined;
  const answered = writes.flatMap((request) =>
    request.status === undefined ? [] : [request.status]
  );
  // A 2xx from a GraphQL-style endpoint proves nothing: they answer 200 with errors in the body
  // and send reads as POST. It did answer, so it is a race: read again, never press again.
  const yes = writes.find(
    (request) =>
      request.status !== undefined &&
      took(request.status) &&
      request.role !== "query"
  )?.status;
  if (yes !== undefined) {
    return { verification: "confirmed", proof: "hear", status: yes };
  }
  const queried = writes.find(
    (request) =>
      request.status !== undefined &&
      took(request.status) &&
      request.role === "query"
  )?.status;
  if (queried !== undefined) {
    return { verification: "inconclusive", cause: "race", status: queried };
  }
  // Still out, cut off with no answer, or a server error: it may have gone through. Never again
  // on that account. An answer with a status is judged by its status, whatever came after it.
  const out = writes.some((request) => request.status === undefined);
  const broke = answered.find((status) => status >= 500);
  if (out || broke !== undefined) {
    return { verification: "inconclusive", cause: "race", status: broke };
  }
  // Every answer was a 4xx: the site said no, so the form or the page needs something first.
  return { verification: "refuted", cause: "state", status: answered[0] };
}

/** Whether no rung got the press to the element, from what the ladder tried. */
function neverDelivered(rungs: readonly RungTried[] | undefined) {
  return (
    rungs !== undefined &&
    rungs.length > 0 &&
    !rungs.some(({ outcome }) => mayHaveDelivered(outcome))
  );
}

/** Why no rung delivered: something on top of it is the page's state; anything else, dropped. */
function undeliveredCause(rungs: readonly RungTried[]): Cause {
  return rungs.at(-1)?.outcome === "covered" ? "state" : "dropped";
}

/**
 * The verdict on one action. Refuted means nothing happened at all that anything could see or
 * hear. Anything that is not plainly the expected result is inconclusive, and an inconclusive
 * action is never repeated on its own account, because a submit that did land and looks like it
 * did not is how a booking is made twice. Without the hear channel or the ladder's facts this is
 * the same verdict as before wave 3c L.
 *
 * The page outranks the site (audit of wave 3c, VA1): sites answer 200 to a booking that failed,
 * with the error on the page or in the body. So hearing confirms on its own only when the page is
 * unchanged and showed no expectation it failed to meet. A write the site took on a page that
 * changed is judged by the page; with an expectation unmet it is a race, never a confirmation and
 * never pressed again.
 */
export function judge(input: VerifyInput): Verdict {
  const { before, after, expect } = input;
  const errors =
    input.heard === undefined
      ? undefined
      : input.heard.consoleErrors + input.heard.pageErrors;
  const pageErrors = errors === undefined || errors === 0 ? undefined : errors;
  const verdict = (found: Verdict): Verdict =>
    pageErrors === undefined ? found : { ...found, pageErrors };

  const changed =
    input.navigated ||
    before.url !== after.url ||
    before.fingerprint !== after.fingerprint;
  // A press that commits them is confirmed only on positive proof (VC1, which replaces VB1's word
  // lists as the proof): the page changed and newly shows something, the decision layer read it
  // as a clear success, the model's own expectation is met, and no failure signal shows. Anything
  // else is unconfirmed: no receipt, never pressed again, and said as such.
  if (input.commits !== undefined) return judgeCommit(input, changed, verdict);
  const wanted = expect && (expect.text ?? expect.urlIncludes) !== undefined;
  let met = false;
  if (wanted) {
    const textMet =
      expect.text === undefined ||
      input.afterText.toLowerCase().includes(expect.text.toLowerCase());
    const urlMet =
      expect.urlIncludes === undefined ||
      after.url.includes(expect.urlIncludes);
    met = textMet && urlMet;
    const alreadyMet =
      input.beforeText !== undefined &&
      (expect.text === undefined ||
        input.beforeText.toLowerCase().includes(expect.text.toLowerCase())) &&
      (expect.urlIncludes === undefined ||
        before.url.includes(expect.urlIncludes));
    if (textMet && urlMet && (changed || !alreadyMet)) {
      return verdict({ verification: "confirmed", proof: "expect" });
    }
  }
  return judgeRest(input, changed, wanted === true, met, verdict);
}

/**
 * The most a bound press's question reads (decision VC3): the page it left, and what the press
 * brought. The question always sees all of both, so a page not read whole, or a longer one, is
 * unclear without asking: a failure line past a cut would never be read (BA-LINES-FIELD).
 */
export const confirmationReads = { page: 12_000, added: 4000 } as const;

/**
 * Why a bound press's page is not asked about, or none when it may be: `too_long` when the page
 * was not read whole or is longer than the question reads, `added_too_long` when what the press
 * brought is. The page and what it brought are lines (`PageSnapshot.lines`), and `whole` is the
 * reading's own word that nothing was cut and no frame went unread, before and after the press.
 */
export function confirmationSkipOf(input: {
  readonly page: string;
  readonly added: string;
  readonly whole: boolean;
}): "too_long" | "added_too_long" | undefined {
  if (!input.whole || input.page.length > confirmationReads.page) {
    return "too_long";
  }
  if (input.added.length > confirmationReads.added) return "added_too_long";
  return undefined;
}

/**
 * A bound press's page as `judge` reads it (BA-LINES-FIELD): its lines, run into one as the text
 * is, so the filters read the whole window the question reads; and its fingerprint with those
 * lines, so a change past the flat text's own bound (a booking's result under a long menu) is a
 * change. Any other step is judged on the reading as it is.
 */
export function pressPageOf(
  reading: Pick<PageSnapshot, "url" | "fingerprint" | "text" | "lines">
) {
  return reading.lines === undefined
    ? {
        state: { url: reading.url, fingerprint: reading.fingerprint },
        words: reading.text,
      }
    : {
        state: {
          url: reading.url,
          fingerprint: `${reading.fingerprint}|${reading.lines}`,
        },
        words: reading.lines.replaceAll("\n", " "),
      };
}

/** The lines of the page after that were not on it before, in order: what the press brought. */
export function addedText(beforeText: string, afterText: string) {
  const before = new Set(
    beforeText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
  );
  return afterText
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !before.has(line))
    .join("\n");
}

/**
 * Whatever says a bound press did not go through, before anything asks whether it did: the
 * failure words newly on the page or "pending" and the like (a fast pre-filter, which can only
 * take a confirmation away), a write to the site answered 4xx or 5xx, or an alert newly shown.
 */
function commitFailure(input: VerifyInput) {
  const beforeText = input.beforeText ?? "";
  const shows = commitShows(input.commits ?? "", beforeText, input.afterText);
  const writes =
    input.heard === undefined
      ? []
      : writesOf(input.heard, [
          hostOfAddress(input.before.url),
          input.actedHost,
        ]);
  const refused = writes.find(
    (request) => request.status !== undefined && request.status >= 400
  )?.status;
  return {
    shows,
    refused,
    pending: newlyShows(notDoneWords, beforeText, input.afterText),
    failed: shows.failed || refused !== undefined || input.alerted === true,
  };
}

/** Whether the model's own expectation, when it gave one, is met on the page after. */
function expectationMet(input: VerifyInput) {
  const { expect } = input;
  if (!expect || (expect.text ?? expect.urlIncludes) === undefined) return true;
  return (
    (expect.text === undefined ||
      input.afterText.toLowerCase().includes(expect.text.toLowerCase())) &&
    (expect.urlIncludes === undefined ||
      input.after.url.includes(expect.urlIncludes))
  );
}

/**
 * Whether a bound press's page is worth the decision layer's question: it changed, newly shows
 * something, the model's expectation is met, and nothing says it failed or is still pending. The
 * answer is the one thing that can confirm it (decision VC1); without this, it is unconfirmed.
 */
export function needsConfirmation(input: VerifyInput) {
  if (input.commits === undefined) return false;
  const changed =
    input.navigated ||
    input.before.url !== input.after.url ||
    input.before.fingerprint !== input.after.fingerprint;
  const failure = commitFailure(input);
  return (
    changed &&
    !failure.failed &&
    !failure.pending &&
    expectationMet(input) &&
    addedText(input.beforeText ?? "", input.afterText) !== ""
  );
}

/** The verdict on a press that commits them (decision VC1). Never confirmed without proof. */
function judgeCommit(
  input: VerifyInput,
  changed: boolean,
  verdict: (found: Verdict) => Verdict
): Verdict {
  const failure = commitFailure(input);
  const status =
    failure.refused ??
    input.heard?.requests.find((request) => request.status !== undefined)
      ?.status;
  // An error beside a confirmation is unclear: never confirmed, never pressed again.
  if (failure.shows.failed && failure.shows.done) {
    return verdict({
      verification: "inconclusive",
      cause: "missed",
      unconfirmed: true,
    });
  }
  if (failure.failed || (changed && input.confirmation === "failed")) {
    return verdict({
      verification: "refuted",
      cause: "state",
      failed: true,
      unconfirmed: true,
      status,
    });
  }
  if (needsConfirmation(input) && input.confirmation === "succeeded") {
    return verdict({ verification: "confirmed", proof: "expect" });
  }
  // Short of proof, the cause is what the page and the site say, and it is never a confirmation.
  const rest = judgeRest(input, changed, true, false, verdict);
  if (rest.verification === "confirmed") {
    return verdict({
      verification: "inconclusive",
      cause: rest.proof === "hear" ? "race" : "missed",
      status: rest.status,
      unconfirmed: true,
    });
  }
  return { ...rest, unconfirmed: true };
}

/** The verdict once no expectation was met: what the site heard, then the page, decide. */
function judgeRest(
  input: VerifyInput,
  changed: boolean,
  wanted: boolean,
  met: boolean,
  verdict: (found: Verdict) => Verdict
): Verdict {
  const { before } = input;
  if (input.rungs !== undefined && neverDelivered(input.rungs) && !changed) {
    return verdict({
      verification: "refuted",
      cause:
        input.blocked === undefined ? undeliveredCause(input.rungs) : "state",
    });
  }
  // Once a new document loaded, the old page's own requests were cut off with it, so only a
  // document's write still speaks for the action.
  const heard =
    input.heard === undefined
      ? undefined
      : byHearing(
          writesOf(input.heard, [
            hostOfAddress(before.url),
            input.actedHost,
          ]).filter(
            (request) => !input.navigated || request.kind === "document"
          )
        );
  if (heard?.verification === "confirmed") {
    // Only an unchanged page with no expectation unmet lets the site's answer stand on its own.
    if (!changed && (!wanted || met)) return verdict(heard);
    if (wanted && !met) {
      return verdict({
        verification: "inconclusive",
        cause: "race",
        status: heard.status,
      });
    }
    // The page changed and nothing was expected of it: the page decides, as it would unheard, and
    // the status the site answered goes with it for the trace.
    return verdict({
      verification: "confirmed",
      proof: "page",
      status: heard.status,
    });
  }
  if (heard) return verdict(heard);
  if (changed) {
    return verdict(
      wanted
        ? { verification: "inconclusive", cause: "missed" }
        : { verification: "confirmed", proof: "page" }
    );
  }
  if (input.blocked !== undefined) {
    return verdict({ verification: "refuted", cause: "state" });
  }
  if (!input.targetStillThere) {
    return verdict({ verification: "inconclusive", cause: "missed" });
  }
  if (input.stillLoading === true) {
    return verdict({ verification: "inconclusive", cause: "race" });
  }
  // The same page, unchanged, with what was pressed still there to press, and nothing heard.
  // Delivered and unseen is the reader's miss until another channel says otherwise.
  const delivered = input.rungs !== undefined && !neverDelivered(input.rungs);
  return verdict({
    verification: "refuted",
    cause: delivered ? "missed" : "dropped",
  });
}

/**
 * Whether a refuted action counts towards looking at pixels. The page being in the way does not:
 * the answer to that is to scroll or dismiss, and a picture would show the same thing.
 */
export function countsTowardsVision(verdict: Verdict) {
  return verdict.verification === "refuted" && verdict.cause !== "state";
}

/**
 * One fixed line for the model on a verdict that needs more than its word, or none. No page words:
 * only the verdict, the cause, a status and a count.
 */
export function verdictLine(verdict: Verdict): string | undefined {
  const errors =
    verdict.pageErrors === undefined
      ? ""
      : ` The page logged ${String(verdict.pageErrors)} script error${verdict.pageErrors === 1 ? "" : "s"} after it.`;
  const status =
    verdict.status === undefined ? "" : ` (${String(verdict.status)})`;
  if (verdict.failed === true) {
    return `The page shows it did not go through. It was pressed once and is never pressed again on this yes: tell them exactly what the page says, and never say it is booked or paid.${errors}`;
  }
  if (verdict.unconfirmed === true) {
    return `It was pressed once and nothing confirms it went through. It is never pressed again on this yes: pass on the result's report as it is, and never say it is booked or paid.${errors}`;
  }
  if (verdict.verification === "confirmed") {
    return verdict.proof === "hear"
      ? `The site answered${status}, though the page looks the same: never press it again. Read the page for what it shows, since an answer alone is not proof it worked.${errors}`
      : errors === ""
        ? undefined
        : errors.trim();
  }
  switch (verdict.cause) {
    case "dropped":
      return `The press never reached it, by any way of pressing. Try another way.${errors}`;
    case "missed":
      return verdict.verification === "refuted"
        ? `It was pressed and nothing changed that could be seen or heard. Try another way, or look at a picture.${errors}`
        : `It was pressed once and the page changed, but not as expected. Read the page; never press it again on that account.${errors}`;
    case "state":
      return verdict.status === undefined
        ? `Something is in the way: scroll to it, or close what covers it, then press it.${errors}`
        : `The site refused it${status}. Read what the page says and fix that before pressing again.${errors}`;
    case "race":
      return verdict.status !== undefined && took(verdict.status)
        ? `The site answered${status}, but the page does not show it worked. It was pressed once and is never pressed again: read the page and report exactly what it shows.${errors}`
        : `The site has not finished answering${status}. It was pressed once and is never pressed again: read the page again.${errors}`;
    case undefined:
      return errors === "" ? undefined : errors.trim();
  }
  return undefined;
}

/** A code for the trace, with no page content: `hear.200`, `missed`, `state.422`, `expect`. */
export function verdictCode(verdict: Verdict) {
  const head =
    verdict.failed === true
      ? "failed"
      : (verdict.cause ?? verdict.proof ?? verdict.verification);
  return verdict.status === undefined
    ? head
    : `${head}.${String(verdict.status)}`;
}
