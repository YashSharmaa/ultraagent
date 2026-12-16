/**
 * The decision layer's readings of what a job's figures are (decision OWN87, `core/compute/
 * meaning.ts`), and the re-derivation of a figure a worker worked out itself (OWN89, the founder's
 * ruling of 2026-11-30: "we want details and reliable, sometimes simple arithmetic llm can handle").
 *
 * Every word the reading is handed is screened first, whole, as a background read that notes
 * nothing on a session (SCV1): a read's words around a figure, their request, a claim, and the
 * worker's own words for what a figure is. A text the screen held or could not read is not asked
 * about, so its figure is refused, never worked unread. The screen's reads (a few at a time) and
 * the question each have a deadline of their own. Never throws: a failure is no reading, and no
 * reading refuses.
 */
import { productionComposition } from "@compose/production";
import {
  armsCounted,
  contentScreenConfig,
  workOutLimits,
} from "@config/settings";
import {
  exactlyOf,
  moneyInWords,
  passageOf,
  placeOf,
  readFigure,
  sameFigure,
  sameStated,
  statedAmong,
  statedByFormAlone,
  tokensOf,
  writesOtherScript,
} from "@core/compute/amounts";
import type { Located, Token } from "@core/compute/amounts";
import { figuresConfirmed } from "@core/compute/meaning";
import { recordsBacked } from "@core/judge/deterministic";
import { linesRestOnFacts } from "@core/judge/lead-asks";
import { relevantPart } from "@core/judge/questions";
import type {
  ClaimAsked,
  InputAsked,
  WorkingAsked,
} from "@core/compute/meaning";
import {
  connectorReadSource,
  countWorked,
  listPassageOf,
  rederive,
  rederiveCount,
  withPeriod,
} from "@core/compute/work-out";
import type { Derivation, Period, PoolFigure } from "@core/compute/work-out";
import { channelIdSchema } from "@core/control-plane/types";
import {
  figureSourcesOf,
  figureTextsOf,
  rederivedPrefix,
  rederivedSource,
  statesARefusedFigure,
} from "@core/orchestration/fan-in";
import type { FigureSource } from "@core/orchestration/fan-in";
import { evidenceIdOf } from "@core/orchestration/report";
import type { EvidenceItem, WorkerClaim } from "@core/orchestration/report";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import {
  backgroundReadOf,
  evidenceOf,
  ownWordsOf,
  passedOf,
} from "../messaging/screen";
import type { ScreenedRead } from "../messaging/screen";
import { logFailure, traceMetric } from "../messaging/trace";
import { turnPrompts } from "../registry/turn";
import { screenedOnce } from "./screen-cache";
import type { ScreenCache } from "./screen-cache";

export { rederivedSource } from "@core/orchestration/fan-in";

/** Whose job a reading is for: its task, market, channel and correlation. */
interface ReadingFor {
  readonly taskId: string;
  readonly market: string;
  readonly channel: string;
  readonly subjectHash: string;
  readonly traceId: string;
  /** The job's one map of screened words, shared by every reading as its worker ends (sc-fix). */
  readonly screens?: ScreenCache | undefined;
}

/**
 * Whose words a reading of claims is for (fd-fix, OWN194): a job's, or an errand reply's summary,
 * which has no task and so reads the registry's current view.
 */
export type ClaimsReadingFor = Omit<ReadingFor, "taskId"> & {
  readonly taskId?: string | undefined;
};

function ctlOf(job: ClaimsReadingFor, artifactSet: string, ms: number) {
  return {
    market: job.market,
    signal: AbortSignal.timeout(ms),
    correlationHash: job.subjectHash,
    trace: { traceId: job.traceId, artifactSet },
  };
}

/**
 * Screens each distinct text once, whole, a few at a time (sb-fix-1, F9), each with a deadline of
 * its own from when it starts (sb-fix-3, as the facts door's readings are, now that a research
 * job's claims are read too): what the decision layer is handed is what was written, never a cut
 * that drops what a claim's figure is for, and a long job's last texts are read as its first are.
 * A text longer than the most a reading takes is not screened, and so not asked about, and
 * telemetry hears of it. Undefined for one held, unread or too long.
 */
async function screenAll(
  job: ClaimsReadingFor,
  artifactSet: string,
  texts: readonly string[],
  /**
   * What each text is (fx-final): a source a claim is weighed on (`evidence`), handed on with what
   * the screen held of it as its notice; the worker's own words (`ours`), handed on whole only on
   * the screen's second read's clear no; anything else as before, nothing held or unread.
   */
  how?: {
    readonly prompts: RegistryView;
    readonly as: (text: string) => "strict" | "evidence" | "ours";
  },
  /**
   * How long each text's reads may take, from when it starts: a calculation's `screenMs`, or a
   * job's own background budget for the readings of their own records (ORL2).
   */
  screenMs: number = workOutLimits.screenMs
) {
  const stack = productionComposition.stackFor(job.market);
  const distinct = [...new Set(texts)];
  const read = new Map<string, ScreenedRead | undefined>();
  const settle = async (text: string, raw: ScreenedRead | undefined) => {
    const as = how?.as(text) ?? "strict";
    if (as === "evidence") return evidenceOf(raw);
    if (as === "strict" || how === undefined) return passedOf(raw);
    const { prompts } = how;
    return screenedOnce(job.screens, `\u0000ours\u0000${text}`, () =>
      ownWordsOf(
        stack.contentScreen,
        text,
        raw,
        prompts,
        ctlOf(job, artifactSet, screenMs)
      )
    );
  };
  const queue = [...distinct];
  const next = async (): Promise<void> => {
    const text = queue.shift();
    if (text === undefined) return;
    if (text.length > workOutLimits.screenChars) {
      logFailure(
        "figure reading text too long",
        new Error(String(text.length))
      );
      read.set(text, undefined);
    } else {
      read.set(
        text,
        await settle(
          text,
          await screenedOnce(job.screens, text, () =>
            // Inside its own time, read once more where the guard did not answer (TKC13).
            backgroundReadOf(
              stack.contentScreen,
              text,
              "tool_result",
              ctlOf(job, artifactSet, screenMs),
              true
            )
          )
        )
      );
    }
    await next();
  };
  await Promise.all(
    Array.from(
      { length: Math.min(workOutLimits.screensInFlight, distinct.length) },
      next
    )
  );
  return read;
}

/** An input to ask about: the figure our code writes, and the worker's and the read's words. */
interface InputToAsk {
  readonly figure: string;
  /** As our code holds it, in plain digits with its currency (`exactlyOf`, sb-fix-2). */
  readonly exactly?: string | undefined;
  readonly is: string;
  readonly per?: Period | undefined;
  readonly passage: string;
  readonly request: boolean;
}

/**
 * A `work-out` call read on the decision layer, in one call (OWN87, OWN88): the places of the inputs
 * read clearly as stated as the worker says, and whether the working reads clearly as coming to
 * what the worker says the result is, its period shown (F5). Undefined where nothing could be read
 * (a failure, a deadline, a held text, or the working's answer from an arm `armsCounted` does not
 * list, ARM2): the calculation then stands refused as unchecked.
 */
export async function workOutReading(
  job: ReadingFor & {
    /** Their request, handed to the working's question (sb-fix-2): the result is for what they asked. */
    readonly request?: string | undefined;
  },
  inputs: readonly InputToAsk[],
  result: {
    readonly is: string;
    readonly written: string;
    readonly working: string;
  }
): Promise<
  { readonly inputs: ReadonlySet<number>; readonly result: boolean } | undefined
> {
  try {
    const prompts = await turnPrompts({
      taskId: job.taskId,
      market: job.market,
    });
    const request = job.request?.trim() ?? "";
    const screened = await screenAll(job, prompts.set, [
      result.is,
      ...inputs.flatMap(({ is, passage }) => [is, passage]),
      ...(request === "" ? [] : [request]),
    ]);
    const label = screened.get(result.is);
    if (label === undefined) return undefined;
    // Their own words, read beside the working: one held or unread refuses the calculation.
    const asked = request === "" ? undefined : screened.get(request);
    if (request !== "" && asked === undefined) return undefined;
    const read: InputAsked[] = [];
    for (const each of inputs) {
      const is = screened.get(each.is);
      const passage = screened.get(each.passage);
      if (is === undefined || passage === undefined) return undefined;
      read.push({
        figure: each.figure,
        exactly: each.exactly,
        is,
        per: each.per,
        passage,
        request: each.request,
      });
    }
    const answered = await figuresConfirmed(
      productionComposition.stackFor(job.market).llm,
      ctlOf(job, prompts.set, workOutLimits.questionMs),
      prompts,
      {
        channel: channelIdSchema.safeParse(job.channel).data,
        inputs: read,
        asked,
        armsCounted,
        workings: [
          {
            claim: label,
            target: result.written,
            working: result.working,
            figures: read.map(({ passage, request: theirs, exactly }, at) => ({
              figure: withPeriod(inputs[at]?.figure ?? "", inputs[at]?.per),
              exactly,
              passage,
              request: theirs,
            })),
          },
        ],
      }
    );
    // The working's answer from an arm that does not count for it is no reading (ARM2): the
    // calculation stands unchecked, never refused as a clear no would bind it.
    if (!answered.workingsCounted) return undefined;
    return { inputs: answered.inputs, result: answered.workings.has(0) };
  } catch (cause) {
    logFailure("work out inputs", cause);
    return undefined;
  }
}

/**
 * The money and per cents a claim states that neither their request, a read the claim cites, nor a
 * working of ours it cites writes, by the one reader's normal form: what a worker worked out
 * itself, and what re-derivation searches a working for. A figure an uncited read happens to write
 * is no source of it (sb-fix-3).
 */
function figuresNoneStates(
  claim: WorkerClaim,
  evidence: readonly EvidenceItem[],
  request: string
): readonly Located[] {
  const stated = figureSourcesOf(claim, evidence, request, "cited").flatMap(
    (source) => tokensOf(source.text)
  );
  return tokensOf(claim.text).flatMap((token) =>
    token.class === "figure" &&
    (token.figure.kind === "money" || token.figure.kind === "percent") &&
    !stated.some((each) => sameStated(token, each))
      ? [token.figure]
      : []
  );
}

/**
 * The counts a claim states that neither their request nor a read it cites writes (fd-fix, OWN195):
 * "Tom sent 3 invoices", "5 people accepted", where the worker counted a list itself. Whole counts
 * above nought only; a working of ours is no source of one here.
 */
function countsNoneStates(
  claim: WorkerClaim,
  evidence: readonly EvidenceItem[],
  request: string
): readonly Located[] {
  const stated = figureSourcesOf(claim, evidence, request, "cited")
    .filter((source) => source.worked === undefined)
    .flatMap((source) => tokensOf(source.text));
  return tokensOf(claim.text).flatMap((token) =>
    token.class === "figure" &&
    token.figure.kind === "count" &&
    token.figure.value.bottom === 1n &&
    token.figure.value.top > 0n &&
    !stated.some((each) => sameStated(token, each))
      ? [token.figure]
      : []
  );
}

/**
 * The structured reads a claim cites, whose lists a count of it may be counted from (OWN195): only
 * one our connector door kept (fd-close, OWN196), where our own code says which lists are whole.
 */
function listsFor(claim: WorkerClaim, evidence: readonly EvidenceItem[]) {
  return evidence.flatMap((item) =>
    item.kind === "connector" &&
    item.source === connectorReadSource &&
    claim.evidence.includes(item.id) &&
    figureTextsOf(item).length > 0
      ? [{ id: item.id, text: item.text }]
      : []
  );
}

/**
 * The pool a search may use (sb-fix-1, F3): their request's figures and the figures of the reads
 * the claim cites, never another read of the job, nor a working of ours, nor a time.
 */
function poolFor(
  claim: WorkerClaim,
  evidence: readonly EvidenceItem[],
  request: string
): readonly (PoolFigure & { readonly source: string })[] {
  const sources = figureSourcesOf(claim, evidence, request).filter(
    (source) =>
      source.worked === undefined &&
      (source.id === "request" || claim.evidence.includes(source.id))
  );
  const pool: (PoolFigure & { readonly source: string })[] = [];
  for (const { id, text } of sources) {
    for (const token of tokensOf(text)) {
      if (token.class !== "figure" || token.figure.kind === "time") continue;
      const { figure } = token;
      if (
        pool.some(
          (each) =>
            each.from === id &&
            sameStated({ class: "figure", figure: each.figure }, token)
        )
      ) {
        continue;
      }
      pool.push({ figure, from: id, source: text });
    }
  }
  return pool.slice(0, workOutLimits.rederive.poolAtMost);
}

/** The pool figures a working takes, each with the words around it in its read. */
function figuresOf(
  way: Derivation,
  pool: readonly (PoolFigure & { readonly source: string })[]
) {
  return [
    ...new Set(way.steps.flatMap((step) => step.of.filter((at) => at >= 0))),
  ].flatMap((at) => {
    const used = pool[at];
    return used === undefined
      ? []
      : [
          {
            figure: withPeriod(used.figure.written, used.figure.per),
            exactly: exactlyOf(used.figure),
            passage: passageOf(
              used.source,
              used.figure,
              workOutLimits.passageChars
            ),
            request: used.from === "request",
            from: used.from,
          },
        ];
  });
}

/**
 * The claims with a working our code found for a figure the worker stated itself, kept as a read of
 * ours (OWN89): each claim's money and per cents no read writes are searched for (`rederive`: one
 * operation over their request and the reads the claim cites, then a conversion to the period the
 * claim writes, and only where that one working, and no near figure, comes out), and a working the
 * decision layer reads clearly as the claim's own figure is kept, its id added to the claim's
 * evidence, so the judge reads the figure as it reads any read's. A figure with no working, or
 * none read as the claim's, is left as it was: said with its marker on a research job (ANA1), left
 * out of their own records (OWN78). A claim stating a figure our code refused, a working the
 * decision layer read as not what its worker said included, is never searched for (F8).
 * Never throws; one decide call for the job.
 */
export async function withRederived(
  job: ReadingFor & { readonly request: string },
  claims: readonly WorkerClaim[],
  evidence: readonly EvidenceItem[],
  /** Claims judged before, left as they stood. */
  stood: ReadonlySet<WorkerClaim>,
  keep: (items: readonly EvidenceItem[]) => Promise<boolean>
): Promise<{
  readonly claims: readonly WorkerClaim[];
  readonly evidence: readonly EvidenceItem[];
}> {
  const unchanged = { claims, evidence };
  try {
    const found: {
      readonly claim: number;
      readonly target: Located;
      /** Each step's working, as shown, joined. */
      readonly shown: string;
      readonly result: string;
      readonly per?: Period | undefined;
      readonly figures: readonly {
        readonly figure: string;
        readonly exactly?: string | undefined;
        readonly passage: string;
        readonly request: boolean;
        readonly from: string;
      }[];
    }[] = [];
    let targets = 0;
    for (const [at, claim] of claims.entries()) {
      // A claim judged before is weighed as it stood; one stating a figure our code refused is
      // found wrong, and no working of ours may back it (OWN84, F8).
      if (stood.has(claim) || statesARefusedFigure(claim, evidence)) continue;
      for (const target of figuresNoneStates(claim, evidence, job.request)) {
        if (targets >= workOutLimits.rederive.targetsAtMost) break;
        targets += 1;
        const pool = poolFor(claim, evidence, job.request);
        const ways = rederive({
          target,
          pool,
          mostWays: workOutLimits.rederive.waysAtMost,
        });
        for (const way of ways) {
          found.push({
            claim: at,
            target,
            shown: way.shown.join("; "),
            result: way.result.written,
            per: way.result.per,
            figures: figuresOf(way, pool),
          });
        }
      }
      // A count of records the worker stated without counting it here (fd-fix, OWN195): the one
      // list, or the one field's value of one list, a read it cites holds that many of, counted by
      // our code, and read on the decision layer as the claim's own count.
      const lists = listsFor(claim, evidence);
      if (lists.length === 0) continue;
      for (const target of countsNoneStates(claim, evidence, job.request)) {
        if (targets >= workOutLimits.rederive.targetsAtMost) break;
        targets += 1;
        for (const way of rederiveCount({ target, reads: lists })) {
          const read = lists.find(({ id }) => id === way.from)?.text ?? "";
          const worked = countWorked(way.listed, way);
          // Every record, marked counted or not (fd-close, OWN196); one too long is not read.
          const digest = listPassageOf(way, read, workOutLimits);
          if (digest === undefined) continue;
          const { records, passage } = digest;
          found.push({
            claim: at,
            target,
            shown: `${worked.shown} = ${worked.written}`,
            result: worked.written,
            figures: [
              { figure: records, passage, request: false, from: way.from },
            ],
          });
        }
      }
    }
    if (found.length === 0) return unchanged;
    const prompts = await turnPrompts({
      taskId: job.taskId,
      market: job.market,
    });
    const theirWords = job.request.trim();
    const screened = await screenAll(job, prompts.set, [
      ...found.map((each) => claims[each.claim]?.text ?? ""),
      ...found.flatMap((each) => each.figures.map(({ passage }) => passage)),
      ...(theirWords === "" ? [] : [theirWords]),
    ]);
    // Their own words, beside every working (sb-fix-2): a page's count is never their own.
    const theirs = theirWords === "" ? undefined : screened.get(theirWords);
    if (theirWords !== "" && theirs === undefined) return unchanged;
    const asked: { readonly at: number; readonly working: WorkingAsked }[] = [];
    for (const [at, each] of found.entries()) {
      const claim = screened.get(claims[each.claim]?.text ?? "");
      const figures = each.figures.flatMap(
        ({ figure, exactly, passage, request }) => {
          const words = screened.get(passage);
          return words === undefined
            ? []
            : [{ figure, exactly, passage: words, request }];
        }
      );
      if (claim === undefined || figures.length !== each.figures.length) {
        continue;
      }
      asked.push({
        at,
        working: {
          claim,
          target: withPeriod(each.target.written, each.target.per),
          working: each.shown,
          figures,
        },
      });
    }
    if (asked.length === 0) return unchanged;
    const { workings: held } = await figuresConfirmed(
      productionComposition.stackFor(job.market).llm,
      ctlOf(job, prompts.set, workOutLimits.questionMs),
      prompts,
      {
        channel: channelIdSchema.safeParse(job.channel).data,
        inputs: [],
        asked: theirs,
        armsCounted,
        workings: asked.map(({ working }) => working),
      }
    );
    // The one working read as each claim's figure is kept, once.
    const kept = new Map<string, EvidenceItem>();
    const added = new Map<number, string[]>();
    for (const [place, { at }] of asked.entries()) {
      if (!held.has(place)) continue;
      const each = found[at];
      if (each === undefined) continue;
      const key = `${String(each.claim)}:${each.target.written}`;
      if (kept.has(key)) continue;
      const from = [...new Set(each.figures.map((figure) => figure.from))];
      const item: EvidenceItem = {
        id: evidenceIdOf(`rederived:${job.taskId}:${key}`),
        kind: "execution",
        source: rederivedSource,
        text: `${rederivedPrefix}${JSON.stringify({
          from,
          worked: each.shown,
          result: each.result,
          per: each.per,
        })}`,
      };
      kept.set(key, item);
      added.set(each.claim, [...(added.get(each.claim) ?? []), item.id]);
    }
    if (kept.size === 0) return unchanged;
    const items = [...kept.values()];
    if (!(await keep(items))) return unchanged;
    return {
      claims: claims.map((claim, at) => {
        const more = added.get(at) ?? [];
        return more.length === 0
          ? claim
          : {
              ...claim,
              // Its own reads first; past eight, the last gives way to our working.
              evidence: [
                ...claim.evidence.slice(0, Math.max(0, 8 - more.length)),
                ...more,
              ],
            };
      }),
      evidence: [...evidence, ...items],
    };
  } catch (cause) {
    logFailure("rederive figures", cause);
    return unchanged;
  }
}

/** A token of a claim to read, with the source that states it and the words handed on with it. */
interface Ask {
  readonly claim: WorkerClaim;
  /** The claim's token this asks about. */
  readonly token: Token;
  /**
   * Every source that states the token, in the order one is picked (OWN235): where the screen held
   * the part of the first that states it, the next is read instead.
   */
  readonly candidates: readonly {
    readonly source: FigureSource;
    readonly token: Token;
  }[];
  readonly target: string;
  readonly figure: string;
  /** The figure as our code holds it, where it is one (`exactlyOf`, sb-fix-2). */
  readonly exactly?: string | undefined;
  readonly passage: string;
  readonly working: string;
  readonly request: boolean;
}

/** What is handed on to read a token by: the read's words around it, or a working's own labels. */
function askOf(
  claim: WorkerClaim,
  token: Token,
  source: FigureSource,
  stated: Token,
  candidates: Ask["candidates"] = [{ source, token: stated }]
): Ask {
  const { written } = placeOf(stated);
  const record = source.worked;
  const exactly =
    stated.class === "figure" || stated.class === "range_end"
      ? exactlyOf(stated.figure)
      : undefined;
  if (record === undefined) {
    return {
      claim,
      token,
      candidates,
      target: placeOf(token).written,
      figure: written,
      exactly,
      passage: passageOf(
        source.text,
        placeOf(stated),
        workOutLimits.passageChars
      ),
      working: `${written}, as its words write it, with no arithmetic`,
      request: source.id === "request",
    };
  }
  // A working of ours: what its worker said the result is, and each input, read on the decision
  // layer when it was worked out, handed on beside the working, never the result alone (F2).
  return {
    claim,
    token,
    candidates,
    target: placeOf(token).written,
    figure: withPeriod(record.result, record.per),
    exactly: (() => {
      const result = readFigure(record.result);
      return result === undefined ? undefined : exactlyOf(result);
    })(),
    passage: record.labels.join("; "),
    working: record.worked,
    request: false,
  };
}

/**
 * An ask as the screen let it be read (OWN235, the screen-and-facts verifier's low): the figure and
 * the word after it are taken from the screened words, never from the source as it came, so a
 * figure the screen held, and what follows it, reach no judge. Where the screen held anything of a
 * read's passage, its figure is found again in the screened words, each held part there the
 * notice; where the screened words no longer state it, the next source that does is tried, and
 * with none left the claim is unread (fail closed). A working of ours is its own labels, read when
 * it was worked out. A source whose passage the screen has not read yet is `unscreened`: the pick
 * waits on it, so a later source is never taken ahead of it (QCN29).
 */
function askFromScreened(
  asked: Ask,
  screened: ReadonlyMap<string, ScreenedRead | undefined>
):
  | { readonly ask: Ask; readonly passage: ScreenedRead }
  | { readonly unscreened: string }
  | undefined {
  for (const { source, token: stated } of asked.candidates) {
    const one = askOf(asked.claim, asked.token, source, stated);
    if (!screened.has(one.passage)) return { unscreened: one.passage };
    const passage = screened.get(one.passage);
    if (passage === undefined) continue;
    if (source.worked !== undefined || passage.text === one.passage) {
      return { ask: one, passage };
    }
    const [kept] = statedAmong(
      asked.token,
      tokensOf(passage.text).map((token) => ({ token })),
      (each) => each.token
    );
    if (kept === undefined) continue;
    return {
      ask: {
        ...askOf(
          asked.claim,
          asked.token,
          { ...source, text: passage.text },
          kept.token
        ),
        passage: one.passage,
      },
      passage,
    };
  }
  return undefined;
}

/** The words a claim's sources are handed to the claim's own question by (sb-fix-2). */
function claimSourcesOf(
  claim: WorkerClaim,
  evidence: readonly EvidenceItem[],
  request: string
): readonly { readonly passage: string; readonly request: boolean }[] {
  const tokens = tokensOf(claim.text);
  return figureSourcesOf(claim, evidence, request).flatMap((source) => {
    const theirs = source.id === "request";
    if (!theirs && !claim.evidence.includes(source.id)) return [];
    if (source.text.trim() === "") return [];
    // A working of ours: its labels and its working, as it was read when it was worked out.
    if (source.worked !== undefined) {
      return [
        {
          passage: `${source.worked.labels.join("; ")}: ${source.worked.worked}`,
          request: false,
        },
      ];
    }
    if (source.text.length <= workOutLimits.screenChars) {
      return [{ passage: source.text, request: theirs }];
    }
    // A long read: the words around each figure of the claim it writes, those it states first,
    // then those of the same value however its period or the word after it is written ("₹50,000
    // each quarter" of "AQB: INR 50000", JDG11), each whole as the screen reads it; failing any,
    // the page's opening and the places the claim's names and numbers are written (`relevantPart`,
    // as the judge is shown them), so a menu at the opening is never all it is shown where the
    // claim's names are on the page.
    const read = tokensOf(source.text);
    const stated = [
      ...read.filter((each) => tokens.some((token) => sameStated(token, each))),
      ...read.filter((each) =>
        tokens.some(
          (token) =>
            !sameStated(token, each) &&
            (token.class === "figure" || token.class === "range_end") &&
            (each.class === "figure" || each.class === "range_end") &&
            sameFigure(token.figure, each.figure)
        )
      ),
    ];
    if (stated.length === 0) {
      return [
        {
          passage: relevantPart(
            source.text,
            claim.text,
            workOutLimits.screenChars
          ),
          request: theirs,
        },
      ];
    }
    return stated.slice(0, 4).map((each) => ({
      passage: passageOf(
        source.text,
        placeOf(each),
        workOutLimits.passageChars
      ),
      request: theirs,
    }));
  });
}

/**
 * The words of a text within `reach` of a place: lower case, letters alone, four or more of them,
 * so "the", "and" and "for" never tie two places.
 */
function wordsNear(text: string, at: number, end: number, reach: number) {
  return new Set(
    text
      .slice(Math.max(0, at - reach), end + reach)
      .toLowerCase()
      .match(/\p{L}{4,}/gu) ?? []
  );
}

/**
 * The places a read writes a claim's figure, nearest the claim's own words first (JDG12): where a
 * page writes ₹50,000 three times, the decision layer reads the place whose words around it the
 * claim's words around it share most ("initial deposit of ₹50,000" for "₹50,000 initial
 * funding"), not the first ("free cash withdrawals of up to ₹50,000 per day"), where it would
 * rightly say no. Ties keep the read's order. Only an order: each place is still read and screened
 * as before, and a figure no read writes has no place at all.
 */
function nearestFirst<
  T extends { readonly source: FigureSource; readonly token: Token },
>(claimText: string, token: Token, found: readonly T[]): readonly T[] {
  const place = placeOf(token);
  // The claim's words right beside its figure count most ("initial" of "₹50,000 initial
  // funding"), then those of its clause, each against a passage's worth around each place.
  const beside = wordsNear(
    claimText,
    place.at,
    place.end,
    workOutLimits.nearest.besideChars
  );
  const clause = wordsNear(
    claimText,
    place.at,
    place.end,
    workOutLimits.nearest.clauseChars
  );
  const shared = (each: T) => {
    const at = placeOf(each.token);
    const around = wordsNear(
      each.source.text,
      at.at,
      at.end,
      workOutLimits.nearest.aroundChars
    );
    const count = (words: ReadonlySet<string>) =>
      [...words].filter((word) => around.has(word)).length;
    return count(beside) * clause.size + count(clause);
  };
  return found
    .map((each, at) => ({ each, at, shared: shared(each) }))
    .toSorted((a, b) => b.shared - a.shared || a.at - b.at)
    .map(({ each }) => each);
}

/** Pieces of a list, so that no piece's weight runs past `most`, in order; one heavier stands alone. */
function piecesOf<T>(
  items: readonly T[],
  weight: (item: T) => number,
  most: number
) {
  const pieces: T[][] = [];
  let current: T[] = [];
  let held = 0;
  for (const item of items) {
    const its = weight(item);
    if (current.length > 0 && held + its > most) {
      pieces.push(current);
      current = [];
      held = 0;
    }
    current.push(item);
    held += its;
  }
  if (current.length > 0) pieces.push(current);
  return pieces;
}

/**
 * The claims whose figures the decision layer reads clearly as stated (OWN90, sb-fix-1 F1 and F2,
 * sb-fix-2, sb-fix-3), by one rule for both kinds of job: every number-like token of a claim is
 * one a source of it states (`figureSourcesOf`), by the one reader's normal form, and an unclassed
 * token is stated by nothing. A source is their own request (the person's words alone, never a
 * planner's labels), a read the claim cites, or a working of ours it cites, for its result alone,
 * with its period; never a worker's own words (a document it made, a card's heading).
 *
 * - Their own records (`own records`): each claim is asked whole by its own typed question
 *   (`question/own-records.claim-stated`): whether every amount, count, date, day and time it
 *   states, in digits or in words, its sources state as such. No token found is never a pass, so
 *   a claim of words alone is asked too. Beside it, each number-like token is read as what the
 *   claim says it is, in the source that states it: "Sent 11:55 PM" writes the time "free from
 *   11:55 pm" names, but not as when Tom is free. A token no source states cuts the claim before
 *   anything is asked.
 * - A research job (`research`, sb-fix-3, the fifth check's highs and mediums): a token no source
 *   states, unclassed ones included ("AUD 3.570", "A$3 570", "three thousand five hundred
 *   dollars", a range's end), or a claim with no token at all (a figure in words of a language
 *   the reader does not read, sc-fix), asks the claim whole by the same question, and only its
 *   clear yes lets the claim be said plainly; any token, money, a per cent, a count, a date or a
 *   time alike (sc-fix), stated only by their request, or only by a working of ours (its labels
 *   shown), or stated only past a word after it the reader did not read ("₹10" of "₹10 hazaar",
 *   "12 weeks" of "12 months"), is read as what the claim says it is. Only a token a read the
 *   claim cites states by form alone is the judge's, as before. A claim with nothing to ask is
 *   plain at once; any other without every clear yes is said with its marker (ANA1), never
 *   plainly.
 *
 * A working our code found for this very claim (`work_out_rederived`) was read as its figure
 * already and is not asked again, and a claim that is word for word a line our code wrote for a row
 * of their records, cited to the count that holds it (`recordsBacked`, OWN3), is that count's own
 * words: read as stated with nothing asked (QCN43; once nine of ten rows' lines the judge stood
 * were cut here, and the answer named one person under a line counting many more). One digit or date changed is no such line and is asked as any claim is. A claim's questions go in one call; a job's claims over as many
 * calls as they need, at most `workOutLimits.questionsPerCall` questions to a call, each with its
 * own deadline. A claim whose words the screen held or could not read is not read; one whose call
 * failed or ran out of time is not read on their own records, and on a research job is read as
 * the judge left it, since nothing answered no (SAF45). The others stand. Never throws.
 */
export async function figuresReadAsClaimed(
  job: ClaimsReadingFor & { readonly request: string },
  claims: readonly WorkerClaim[],
  evidence: readonly EvidenceItem[],
  mode: "own records" | "research" = "own records",
  /**
   * For words about to take the place of findings already checked (OWN186, a composed answer and a
   * pick line): a research call that is late or fails is asked once more with a fresh deadline, as
   * their own records' are, and a second miss reads nothing, never the judge's verdict (SAF45 holds
   * for every other caller, whose claims the judge read).
   */
  options: { readonly lateIsNo?: boolean } = {}
): Promise<ReadonlySet<WorkerClaim>> {
  const read = new Set<WorkerClaim>();
  const research = mode === "research";
  const lateIsNo = options.lateIsNo === true;
  // Their own records' readings run at a job's end, behind every read a person waits on, so they
  // wait as a job's lead readings do (`leadScreenMs`, TKC11), never a person's six seconds (ORL2):
  // at six, a free-times job's claims and the finder's passages, each read whole and again by
  // sentence, came back unread and every claim was cut.
  const screenMs = research
    ? workOutLimits.screenMs
    : contentScreenConfig.backgroundReadBudgetMs;
  // What each claim needs read; none for a claim of their own records with a token no source
  // states, which is cut.
  const needs = claims.flatMap((claim) => {
    if (!research && recordsBacked(claim, evidence)) {
      read.add(claim);
      return [];
    }
    const sources = figureSourcesOf(
      claim,
      evidence,
      job.request,
      research ? "cited" : "every read"
    );
    const stated = sources.flatMap((source) =>
      tokensOf(source.text).map((token) => ({ source, token }))
    );
    const asks: Ask[] = [];
    const tokens = tokensOf(claim.text);
    // A research claim with no token the reader finds is asked whole too, as one of their own
    // records is (sc-fix): a figure written in words of a language the reader does not read
    // ("dreihundert Euro", "पाँच सौ") is a figure nobody checked, so no token found is no pass.
    // And one that names money in words with no figure beside it, or writes a word of another
    // script, whatever else it holds (fx-final): "Plan B पाँच सौ रुपये a month" beside a read ₹499
    // was the judge's alone. And every claim of words about to take the place of findings already
    // checked (`lateIsNo`, OWN186; the cold check's F1 and CF47-1): each of its figures stated by
    // form somewhere is no proof the sentence says them of what they were said of ("Delivery is
    // A$100, free over A$20." of "Delivery is A$20; free over A$100"), so it is asked whole and
    // goes only on a clear yes, never by its tokens alone with no call made.
    let whole =
      lateIsNo ||
      !research ||
      tokens.length === 0 ||
      moneyInWords(claim.text) ||
      writesOtherScript(claim.text);
    for (const token of tokens) {
      if (research && token.class === "not_figure" && token.why === "link") {
        continue;
      }
      // An id that leaves its owner out stands on exactly one reference (`statedAmong`).
      const found = statedAmong(token, stated, (each) => each.token);
      if (found.length === 0) {
        if (!research) return [];
        whole = true;
        continue;
      }
      if (token.class === "not_figure" && token.why === "link") continue;
      if (!research) {
        // Asked on the read that states it before a working of ours, and on their request last
        // (fx-final): the read's own words are the proof a record's figure has, and their request
        // may name it only as something they want done ("comment on ENG-12").
        const reads = nearestFirst(
          claim.text,
          token,
          found.filter(
            (each) =>
              each.source.id !== "request" && each.source.worked === undefined
          )
        );
        const [first] = [
          ...reads,
          ...found.filter((each) => each.source.worked !== undefined),
          ...found.filter((each) => each.source.id === "request"),
        ];
        if (first === undefined) return [];
        if (
          found.some((each) => each.source.worked?.source === rederivedSource)
        ) {
          continue;
        }
        asks.push(
          askOf(claim, token, first.source, first.token, [
            ...reads,
            ...found.filter((each) => each.source.worked !== undefined),
            ...found.filter((each) => each.source.id === "request"),
          ])
        );
        continue;
      }
      // A research claim's token stated by form alone by a read it cites is the judge's to weigh.
      // Every other, a count, a date and a time as well as money and a per cent, is read on the
      // decision layer as what the claim says it is (sc-fix): "12 weeks" of a page's "12 months",
      // a warranty's "3 years" or a flight's "3 Dec" stated only by their request, are never said
      // plainly on the judge alone.
      const byRead = nearestFirst(
        claim.text,
        token,
        found.filter(
          (each) =>
            each.source.id !== "request" && each.source.worked === undefined
        )
      );
      if (
        byRead.some((each) => statedByFormAlone(token, each.token)) ||
        found.some((each) => each.source.worked?.source === rederivedSource)
      ) {
        continue;
      }
      const ordered = [
        ...byRead,
        ...found.filter((each) => each.source.worked !== undefined),
        ...found.filter((each) => each.source.id === "request"),
      ];
      const [first] = ordered;
      if (first !== undefined) {
        asks.push(askOf(claim, token, first.source, first.token, ordered));
      }
    }
    if (research && !whole && asks.length === 0) {
      read.add(claim);
      return [];
    }
    return [
      {
        claim,
        asks,
        whole,
        sources: claimSourcesOf(claim, evidence, job.request),
      },
    ];
  });
  if (needs.length === 0) return read;
  try {
    const prompts = await turnPrompts({
      taskId: job.taskId,
      market: job.market,
    });
    const claimTexts = new Set(needs.map(({ claim }) => claim.text));
    // A claim is the worker's own words; a passage, a read or their request, is what it is
    // weighed on (fx-final): what the screen held of a source stays held as its notice, and the
    // claim is still read on the rest, never thrown away whole for one held line of their own
    // request ("tell them LGTM once CI passes" read as an attack cut every claim of a job over
    // their GitHub and Linear).
    const how = {
      prompts,
      as: (text: string) => (claimTexts.has(text) ? "ours" : "evidence"),
    } as const;
    const everyAsk = needs.flatMap(({ asks }) => asks);
    const waitingOn = (
      screenedSoFar: ReadonlyMap<string, ScreenedRead | undefined>
    ) =>
      everyAsk.flatMap((ask) => {
        const found = askFromScreened(ask, screenedSoFar);
        return found !== undefined && "unscreened" in found
          ? [found.unscreened]
          : [];
      });
    const screened = new Map(
      await screenAll(
        job,
        prompts.set,
        [
          ...claimTexts,
          ...needs.flatMap(({ sources }) =>
            sources.map(({ passage }) => passage)
          ),
        ],
        how,
        screenMs
      )
    );
    // Each ask is read on the first source that states its token in words the screen let
    // through (OWN235), so a source is screened only where every one before it was held: a token
    // a long read states in sixty places is screened once, not sixty times (QCN29, a count of
    // 136 people took 300 screens and 70 s), and the pick is the one every source screened gives.
    /* oxlint-disable eslint/no-await-in-loop -- Each round screens only what the one before left unpicked. */
    for (
      let next = waitingOn(screened);
      next.length > 0;
      next = waitingOn(screened)
    ) {
      const before = screened.size;
      for (const [text, words] of await screenAll(
        job,
        prompts.set,
        next,
        how,
        screenMs
      )) {
        screened.set(text, words);
      }
      // A round that settles nothing new ends the reading here: those asks stay unread.
      if (screened.size === before) break;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    // Each claim with its words and the passages of its asks screened; a source the screen could
    // not read is left out, and a claim with no source left is unread.
    const ready = needs.flatMap(
      ({ claim, asks, sources, whole: askedWhole }) => {
        const words = screened.get(claim.text);
        if (words === undefined) return [];
        const workings: WorkingAsked[] = [];
        for (const asked of asks) {
          const found = askFromScreened(asked, screened);
          if (found === undefined || "unscreened" in found) return [];
          const { ask: item, passage } = found;
          workings.push({
            claim: words,
            target: item.target,
            working: item.working,
            figures: [
              {
                figure: item.figure,
                exactly: item.exactly,
                passage,
                request: item.request,
              },
            ],
          });
        }
        const shown: ClaimAsked["sources"][number][] = [];
        for (const source of sources) {
          const passage = screened.get(source.passage);
          if (passage !== undefined) {
            shown.push({ passage, request: source.request });
          }
        }
        if (askedWhole && shown.length === 0) return [];
        return [
          {
            claim,
            workings,
            whole: askedWhole ? { claim: words, sources: shown } : undefined,
          },
        ];
      }
    );
    const calls = piecesOf(
      ready,
      ({ workings, whole }) => workings.length + (whole === undefined ? 0 : 1),
      workOutLimits.questionsPerCall
    ).map(async (piece) => {
      const wholes = piece.flatMap((each) =>
        each.whole === undefined ? [] : [each.whole]
      );
      let answered: Awaited<ReturnType<typeof figuresConfirmed>>;
      const ask = () =>
        figuresConfirmed(
          productionComposition.stackFor(job.market).llm,
          ctlOf(job, prompts.set, workOutLimits.questionMs),
          prompts,
          {
            channel: channelIdSchema.safeParse(job.channel).data,
            inputs: [],
            workings: piece.flatMap((each) => each.workings),
            claims: wholes,
            armsCounted,
          }
        );
      try {
        // On their own records a call that was late or failed is asked once more with a fresh
        // deadline before its claims are cut (ORL2, as TKC1's `askedOnceMore`); a second miss cuts.
        // So too where a miss is no (OWN186).
        answered = await ask().catch((cause: unknown) => {
          if (research && !lateIsNo) throw cause;
          logFailure("figures read as claimed", cause);
          return ask();
        });
      } catch (cause) {
        // On a research job a call that timed out or failed is no doubt (SAF45): nothing answered
        // no, so the judge's verdict stands and the claim is said as it judged it, counted as a
        // second check that went unread. A clear no still marks it. On their own records an
        // unread figure is still no reading of theirs, and is cut as before (OWN78).
        // Where a miss is no (OWN186), nothing is read: the findings as they stood go instead.
        logFailure("figures read as claimed", cause);
        if (!research || lateIsNo) return [];
        traceMetric("judge.claim", piece.length, {
          outcome: "supported",
          id: "late",
        });
        return piece.map((each) => each.claim);
      }
      const { workings, claims: asked } = answered;
      let at = 0;
      let wholeAt = 0;
      return piece.flatMap((each) => {
        const its = each.workings.map((_, offset) => at + offset);
        at += each.workings.length;
        const wholeYes = each.whole === undefined ? true : asked.has(wholeAt);
        if (each.whole !== undefined) wholeAt += 1;
        return wholeYes && its.every((one) => workings.has(one))
          ? [each.claim]
          : [];
      });
    });
    for (const result of await Promise.allSettled(calls)) {
      if (result.status === "fulfilled") {
        for (const claim of result.value) read.add(claim);
      } else {
        logFailure("figures read as claimed", result.reason);
      }
    }
    return read;
  } catch (cause) {
    logFailure("figures read as claimed", cause);
    return read;
  }
}

/**
 * A source's words in pieces of whole sentences, each no longer than a reading screens whole
 * (fd-close): undefined where one sentence alone is longer, since it is never cut to fit.
 */
function piecesOfSentences(source: string, most: number) {
  const pieces: string[] = [];
  let piece = "";
  for (const sentence of source.split(/(?<=[.!?])\s+|\n+/u)) {
    const said = sentence.trim();
    if (said === "") continue;
    if (said.length > most) return undefined;
    const joined = piece === "" ? said : `${piece} ${said}`;
    if (joined.length <= most) {
      piece = joined;
      continue;
    }
    pieces.push(piece);
    piece = said;
  }
  if (piece !== "") pieces.push(piece);
  return pieces;
}

/**
 * Whether a line of ours rests on a source's words, read once on the decision layer (fd-close OWN198, the
 * figures verifier's low; the line question, `linesRestOnFacts`): an errand reply's summary on the
 * reply's own words, so "They agreed to 10% off." is never said of "We can't do 10% off.", nor "You
 * pay A$200 a month." of "We pay you A$200 a month.". The line and each piece of the source are
 * screened first, the source in pieces of whole sentences a reading screens whole. A piece too
 * long, a text held or unread, a failure, or anything short of the question's clear yes is a no.
 * Never throws.
 */
export async function lineRestsOn(
  job: ClaimsReadingFor,
  line: string,
  source: string
): Promise<boolean> {
  try {
    const pieces = piecesOfSentences(source, workOutLimits.screenChars);
    if (pieces === undefined || pieces.length === 0) return false;
    const prompts = await turnPrompts({
      taskId: job.taskId,
      market: job.market,
    });
    const screened = await screenAll(job, prompts.set, [line, ...pieces]);
    const shownLine = screened.get(line);
    const facts = pieces.flatMap((piece) => screened.get(piece) ?? []);
    if (shownLine === undefined || facts.length !== pieces.length) {
      return false;
    }
    const held = await linesRestOnFacts(
      productionComposition.stackFor(job.market).llm,
      ctlOf(job, prompts.set, workOutLimits.questionMs),
      prompts,
      {
        channel: channelIdSchema.safeParse(job.channel).data,
        facts,
        lines: [{ at: 0, line: shownLine }],
      }
    );
    return held.has(0);
  } catch (cause) {
    logFailure("line rests on its source", cause);
    return false;
  }
}
