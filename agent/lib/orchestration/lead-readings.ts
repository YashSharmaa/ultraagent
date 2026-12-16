/**
 * The decision layer's two readings of what they asked that a research job's lead rests on, made
 * as its worker ends and before the lead is settled, so the message and the page say the same
 * (decisions SXS2-P2-12, SXS2-P2-14, `core/judge/lead-asks.ts`): whether they asked for one option,
 * and which parts the worker marked as advice ask what to do, ask or plan. Each fails toward what
 * was said before step P2: a late, failed or unread reading keeps "I haven't named a pick" and
 * answers every part from its facts. A part's words are the worker's, so they go through the screen
 * first, as a background read that notes nothing on a session (SCV1): a part the screen held or
 * could not read is not asked about, and is answered from its facts. The screen's reads and the
 * question each have a deadline of their own, the question's from when it is asked, so a slow
 * screen never spends the question's time (SXR3I-68). A question that went unanswered, or a screen
 * read that came back unread, is asked once more with a fresh deadline before anything it guards is
 * cut (C7); a hold is never asked again. Never throws.
 */
import type { FailurePlace } from "@core/telemetry/failure-places";
import { productionComposition } from "@compose/production";
import {
  armsCounted,
  contentScreenConfig,
  leadReadings,
  writtenLineReadings,
} from "@config/settings";
import { channelIdSchema } from "@core/control-plane/types";
import type { Screened } from "@core/content-screen/outside";
import {
  chooseAsked,
  choicesGiven,
  claimsTagged,
  cellsStateItems,
  countShort,
  factsAboutOptions,
  gapsNotOfTheirAsk,
  linesRestOnFacts,
  oneOptionAsked,
  partsAskingWhatToDo,
  piecesNotAskedToWrite,
  writtenLinesInvent,
  reasonsRestOnFacts,
  rowsAboutOptions,
  suggestionsReadingWhole,
} from "@core/judge/lead-asks";
import {
  aboutKey,
  choiceKey,
  itemKey,
  lineKey,
  reasonKey,
  rowKey,
  writtenKey,
} from "@core/orchestration/pick";
import type {
  LeadPair,
  LeadSide,
  LineToAsk,
  ReasonToAsk,
} from "@core/orchestration/pick";
import { tagCandidates } from "@core/orchestration/claim-labels";
import type { ClaimTag } from "@core/orchestration/claim-labels";
import { boundedAll } from "@core/ports/pacing";
import type { WorkerReport } from "@core/orchestration/report";
import { personWordsOf } from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import {
  backgroundReadOf,
  evidenceOf,
  ownWordsOf,
  passedOf,
} from "../messaging/screen";
import type { ScreenedRead } from "../messaging/screen";
import { logFailure } from "../messaging/trace";
import { turnPrompts } from "../registry/turn";
import { screenedOnce } from "./screen-cache";
import type { ScreenCache } from "./screen-cache";

/**
 * How long the decision layer's question may take, from when it is asked; past it, it is unread.
 * Jev answers first, at about 450 ms at p99 (J8), and hands a call it has not begun to answer in
 * 800 ms to Decisions behind it (`routeDeadlines.jevFirstOutputMs`), which answered 505 judge calls
 * of the live lanes from a developer's machine on 2026-11-28 at a median 432 ms, 1,205 ms at p99 and 2,186 ms at
 * most (SXR3I-69). The question asked of the words composed after a lead (`picksApart` in
 * `fan-in.ts`) goes on the same judge route, and has the same (SXR3I-76).
 */
export const leadQuestionMs = 2500;

/**
 * How long the screen's reads of the parts may take, all at once: a background job's own read
 * budget (`backgroundReadBudgetMs`, CO-2), as every other read of a job waits (TKC11, SBD7), never a
 * person's `readBudgetMs` or a check's own limit (`timeoutMs`). The lanes' hosted checks on
 * 2026-11-28 answered at a median 1,036 ms, 3,084 ms at p99 and 3,880 ms at most (SXR3I-69); a
 * guard that stops answering ends a background read at `shortBudgetMs` (CO-2), so an outage costs
 * no more than before. Past it, a part is unread, and is answered from its facts. The screen's
 * reads of a lead's lines, of a job's own words (`screenedTexts`) and of the words composed after
 * it (`picksApart`) have the same, and past it those words never go (SXR3I-76).
 */
export const leadScreenMs = contentScreenConfig.backgroundReadBudgetMs;

/** The most of a part's words the reading is handed: a part as asked is one short question. */
const partChars = 600;

/**
 * The most of a text said on the reading's yes that the reading takes whole (OWN223): a line, a
 * reason, an option or a fact lent is said whole, so it is screened and read whole, never as its
 * first `partChars` while the rest is said unread. A worker's longest field, a part's detail, is
 * 1,200 characters (`report.ts`); a text past this is not read, so it gets no yes and is not said
 * on one (fail closed).
 */
const saidWholeChars = 1200;

/** A call's market, deadline and correlation, its deadline running from now. */
function ctlOf(task: TaskRow, artifactSet: string, ms: number) {
  return {
    market: task.market,
    signal: AbortSignal.timeout(ms),
    correlationHash: task.subjectHash,
    trace: { traceId: task.traceId, artifactSet },
  };
}

/**
 * The decision layer's question, asked with a deadline of its own from now (`leadQuestionMs`), and
 * asked once more with a fresh one where the first was late or failed (C7, the founder's rule that
 * nothing they asked for is cut for one of our timers): a plan's step, an advice line or a reason
 * is cut only on a reading, or on a second miss, which throws as the first did, so each reading
 * still fails toward what it said before. At most twice `leadQuestionMs` in all.
 */
async function askedOnceMore<T>(
  task: TaskRow,
  artifactSet: string,
  what: FailurePlace,
  ask: (ctl: ReturnType<typeof ctlOf>) => Promise<T>
): Promise<T> {
  try {
    return await ask(ctlOf(task, artifactSet, leadQuestionMs));
  } catch (cause) {
    logFailure(what, cause);
    return ask(ctlOf(task, artifactSet, leadQuestionMs));
  }
}

/**
 * A background read through the screen, read once more with a deadline of its own (`ms`, from now)
 * where the first came back unread (C7): an unanswered check is asked again before the words it
 * guards are cut, and still unread they are cut (fail closed). A read the screen held is never
 * asked again, so a hold is never read twice for a better answer.
 */
async function readOnceMore(
  task: TaskRow,
  artifactSet: string,
  ms: number,
  first: Promise<ScreenedRead>,
  read: (ctl: ReturnType<typeof ctlOf>) => Promise<ScreenedRead>
): Promise<ScreenedRead> {
  const once = await first;
  return once.status === "unscreened"
    ? read(ctlOf(task, artifactSet, ms))
    : once;
}

/** Whether they asked for one option, from their own words alone; undefined where unread. */
export async function oneOptionReading(
  task: TaskRow
): Promise<"asked" | "not_asked" | undefined> {
  try {
    // Worded by the prompt registry as this job reads it now: a registry this process could not
    // read is a failure, and the line stays.
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    return await askedOnceMore(task, prompts.set, "lead one option", (ctl) =>
      oneOptionAsked(
        productionComposition.stackFor(task.market).llm,
        ctl,
        prompts,
        {
          request: task.request,
          channel: channelIdSchema.safeParse(task.channel).data,
        }
      )
    );
  } catch (cause) {
    logFailure("lead one option", cause);
    return undefined;
  }
}

/**
 * Whether they asked us to choose or recommend one among options (decision RSA109), from their own
 * words alone: "asked" or "not_asked" only on a clear reading; undefined where unread.
 */
export async function chooseReading(
  task: TaskRow
): Promise<"asked" | "not_asked" | undefined> {
  try {
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    return await askedOnceMore(
      task,
      prompts.set,
      "lead asks to choose",
      (ctl) =>
        chooseAsked(
          productionComposition.stackFor(task.market).llm,
          ctl,
          prompts,
          {
            request: task.request,
            channel: channelIdSchema.safeParse(task.channel).data,
          }
        )
    );
  } catch (cause) {
    logFailure("lead asks to choose", cause);
    return undefined;
  }
}

/**
 * How many things of one kind they asked for by a number they named, and how many the answer they
 * are about to read gives, where it gives fewer (decision RSA108, `countShort`). The answer goes
 * through the screen first, in pieces each read whole as words of ours (`ownWordsOf`), so its lines
 * are never cut inside one: a piece the screen held or could not read leaves the count unread, and
 * nothing of a count is said. Never throws.
 */
export async function countReading(
  task: TaskRow,
  answer: string
): Promise<{ readonly asked: number; readonly given: number } | undefined> {
  const pieces = piecesOfAnswer(answer);
  if (pieces.length === 0) return undefined;
  try {
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    const shown = await screenedTexts(
      task,
      prompts,
      pieces,
      undefined,
      () => "ours"
    );
    const read = pieces.map((piece) => shown.get(piece));
    if (read.some((piece) => piece === undefined)) return undefined;
    return await askedOnceMore(task, prompts.set, "answer count", (ctl) =>
      countShort(
        productionComposition.stackFor(task.market).llm,
        ctl,
        prompts,
        {
          request: task.request,
          channel: channelIdSchema.safeParse(task.channel).data,
          answer: read.flatMap((piece) => (piece === undefined ? [] : [piece])),
        }
      )
    );
  } catch (cause) {
    logFailure("answer count", cause);
    return undefined;
  }
}

/**
 * A page's words our code read off it, as the screen passed them clean, to be said whole (RSA110):
 * undefined where it held them, could not read them, or they are longer than it reads whole. Never
 * throws.
 */
export async function pageWordsPassed(
  task: TaskRow,
  words: string
): Promise<Screened | undefined> {
  try {
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    return (await screenedTexts(task, prompts, [words])).get(words);
  } catch (cause) {
    logFailure("booking shown", cause);
    return undefined;
  }
}

/** An answer in whole lines, each piece no longer than the screen reads whole (`saidWholeChars`). */
function piecesOfAnswer(answer: string) {
  const pieces: string[] = [];
  let piece = "";
  for (const line of answer.split("\n")) {
    const said = line.slice(0, saidWholeChars);
    if (said.trim() === "") continue;
    if (piece !== "" && piece.length + 1 + said.length > saidWholeChars) {
      pieces.push(piece);
      piece = "";
    }
    piece = piece === "" ? said : `${piece}\n${said}`;
  }
  if (piece !== "") pieces.push(piece);
  return pieces;
}

/**
 * Which of the report's written pieces are delivered as written work (decision RSA111): every piece
 * the screen passed whole as words of ours (`ownWordsOf`), unless the decision layer reads it
 * clearly as nothing they asked to have written (`piecesNotAskedToWrite`). An unsure, late or failed
 * reading delivers it: whether a piece is written work is the worker's typed field, and every line
 * of it is still held by code and by `writtenLineReading`. A piece the screen held or could not read
 * is not said, and is named in `held`, so the chat says a draft was held back (RSA115). Never
 * throws.
 */
export async function writtenReading(
  task: TaskRow,
  report: WorkerReport,
  /** The job's one map of screened words (sc-fix). */
  screens?: ScreenCache
): Promise<{
  readonly deliver: ReadonlySet<number>;
  readonly held: ReadonlySet<number>;
}> {
  const pieces = report.written ?? [];
  if (pieces.length === 0) return { deliver: new Set(), held: new Set() };
  const every = new Set(pieces.map((_, at) => at));
  let prompts: Awaited<ReturnType<typeof turnPrompts>>;
  try {
    prompts = await turnPrompts({ taskId: task.id, market: task.market });
  } catch (cause) {
    logFailure("lead asked to write", cause);
    return { deliver: new Set(), held: every };
  }
  const shown = await screenedTexts(
    task,
    prompts,
    pieces.flatMap(({ asked, text }) => [asked, text]),
    screens,
    () => "ours"
  ).catch((cause: unknown) => {
    logFailure("lead asked to write", cause);
    return new Map<string, Screened>();
  });
  const readable = pieces.flatMap(({ asked, text }, at) => {
    const form = shown.get(asked);
    const words = shown.get(text);
    return form === undefined || words === undefined
      ? []
      : [{ at, asked: form, text: words }];
  });
  const held = new Set(
    [...every].filter((at) => !readable.some((piece) => piece.at === at))
  );
  const notAsked = await askedOnceMore(
    task,
    prompts.set,
    "lead asked to write",
    (ctl) =>
      piecesNotAskedToWrite(
        productionComposition.stackFor(task.market).llm,
        ctl,
        prompts,
        {
          request: task.request,
          channel: channelIdSchema.safeParse(task.channel).data,
          pieces: readable,
        }
      )
  ).catch((cause: unknown) => {
    // Unread delivers: the piece's safety does not rest on this reading.
    logFailure("lead asked to write", cause);
    return new Set<number>();
  });
  return {
    deliver: new Set(
      readable.flatMap(({ at }) => (notAsked.has(at) ? [] : [at]))
    ),
    held,
  };
}

/**
 * The places, among the report's parts, of those the worker marked as advice that the decision
 * layer read as asking what to do, ask or plan. None where it marked none, or the reading failed.
 */
export async function adviceReading(
  task: TaskRow,
  report: WorkerReport
): Promise<ReadonlySet<number>> {
  const marked = (report.parts ?? []).flatMap((part, at) =>
    part.advice === true ? [{ at, asked: part.asked }] : []
  );
  if (marked.length === 0) return new Set();
  try {
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    const stack = productionComposition.stackFor(task.market);
    const screening = ctlOf(task, prompts.set, leadScreenMs);
    const read = await Promise.all(
      marked.map(async ({ at, asked }) => {
        const words = asked.slice(0, partChars);
        const screen = (ctl: ReturnType<typeof ctlOf>) =>
          backgroundReadOf(stack.contentScreen, words, "tool_result", ctl);
        const screened = passedOf(
          await readOnceMore(
            task,
            prompts.set,
            leadScreenMs,
            screen(screening),
            screen
          )
        );
        return screened === undefined ? [] : [{ at, asked: screened }];
      })
    );
    // Its deadline starts here, once every read is in.
    return await askedOnceMore(task, prompts.set, "lead advice", (ctl) =>
      partsAskingWhatToDo(stack.llm, ctl, prompts, {
        request: task.request,
        channel: channelIdSchema.safeParse(task.channel).data,
        parts: read.flat(),
      })
    );
  } catch (cause) {
    logFailure("lead advice", cause);
    return new Set();
  }
}

/**
 * The places, among a worker's gaps, of those the decision layer read clearly as naming nothing
 * they asked for (decision OWN51, `gapsNotOfTheirAsk`): only those leave what a person reads. A
 * gap's words are the worker's, so each goes through the screen first, as a part's do; one the
 * screen held or could not read is not asked about, and stays. None where there is no gap, or the
 * reading failed: every gap is then said as before. Never throws.
 */
export async function gapsReading(
  task: TaskRow,
  gaps: readonly string[],
  /** The job's one map of screened words (sc-fix). */
  screens?: ScreenCache
): Promise<ReadonlySet<number>> {
  if (gaps.length === 0) return new Set();
  try {
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    const stack = productionComposition.stackFor(task.market);
    const screening = ctlOf(task, prompts.set, leadScreenMs);
    const read = await Promise.all(
      gaps.map(async (gap, at) => {
        const words = gap.slice(0, partChars);
        const screen = (ctl: ReturnType<typeof ctlOf>) =>
          backgroundReadOf(stack.contentScreen, words, "tool_result", ctl);
        const screened = passedOf(
          await screenedOnce(screens, words, () =>
            readOnceMore(
              task,
              prompts.set,
              leadScreenMs,
              screen(screening),
              screen
            )
          )
        );
        return screened === undefined ? [] : [{ at, words: screened }];
      })
    );
    return await askedOnceMore(task, prompts.set, "gaps of their ask", (ctl) =>
      gapsNotOfTheirAsk(stack.llm, ctl, prompts, {
        request: task.request,
        channel: channelIdSchema.safeParse(task.channel).data,
        gaps: read.flat(),
      })
    );
  } catch (cause) {
    logFailure("gaps of their ask", cause);
    return new Set();
  }
}

/**
 * The places, among the report's claims, of the claims the decision layer read clearly as opening
 * with a tag the worker put on its own claim, and what each tag comes to (decision DDD4,
 * `claimsTagged`): "Decision input
 * (inference): ..." reached the founder word for word. Only claims that open as a tag might are
 * asked about, each through the screen first, as a gap's words are; one the screen held or could
 * not read is not asked about, and keeps its words. None where none opens so, or the reading failed.
 * Never throws.
 */
export async function tagReading(
  task: TaskRow,
  claims: readonly { readonly text: string }[],
  /** The job's one map of screened words (sc-fix). */
  screens?: ScreenCache
): Promise<ReadonlyMap<number, ClaimTag>> {
  const candidates = tagCandidates(claims);
  if (candidates.length === 0) return new Map();
  try {
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    const stack = productionComposition.stackFor(task.market);
    const shown = await screenedTexts(
      task,
      prompts,
      candidates.map(({ text }) => text),
      screens
    );
    return await askedOnceMore(task, prompts.set, "claim labels", (ctl) =>
      claimsTagged(stack.llm, ctl, prompts, {
        channel: channelIdSchema.safeParse(task.channel).data,
        claims: candidates.flatMap(({ at, text }) => {
          const words = shown.get(text);
          return words === undefined ? [] : [{ at, words }];
        }),
      })
    );
  } catch (cause) {
    logFailure("claim labels", cause);
    return new Map();
  }
}

/**
 * The places, among the report's parts, of the suggestions the hold cut inside a sentence that
 * the decision layer read as still a whole sentence answering its part (decision OWN46,
 * `suggestionsReadingWhole`). None where none was cut, the screen held one, or the reading
 * failed: a cut suggestion nothing read as whole is cut back to its whole sentences or dropped
 * (`withoutFragments`), so a clause never goes on a reading that failed. Never throws.
 */
export async function wholeReading(
  task: TaskRow,
  cut: readonly {
    readonly at: number;
    readonly asked: string;
    readonly answer: string;
  }[]
): Promise<ReadonlySet<number>> {
  if (cut.length === 0) return new Set();
  try {
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    const stack = productionComposition.stackFor(task.market);
    const screening = ctlOf(task, prompts.set, leadScreenMs);
    const screen = async (words: string) => {
      const read = (ctl: ReturnType<typeof ctlOf>) =>
        backgroundReadOf(
          stack.contentScreen,
          words.slice(0, partChars),
          "tool_result",
          ctl
        );
      return passedOf(
        await readOnceMore(
          task,
          prompts.set,
          leadScreenMs,
          read(screening),
          read
        )
      );
    };
    const read = await Promise.all(
      cut.map(async ({ at, asked, answer }) => {
        const [part, left] = await Promise.all([screen(asked), screen(answer)]);
        return part === undefined || left === undefined
          ? []
          : [{ at, asked: part, answer: left }];
      })
    );
    return await askedOnceMore(task, prompts.set, "lead answer whole", (ctl) =>
      suggestionsReadingWhole(stack.llm, ctl, prompts, {
        channel: channelIdSchema.safeParse(task.channel).data,
        answers: read.flat(),
      })
    );
  } catch (cause) {
    logFailure("lead answer whole", cause);
    return new Set();
  }
}

/** Pieces of a list, `size` at a time, in order. */
function batchesOf<T>(items: readonly T[], size: number) {
  const batches: T[][] = [];
  for (let at = 0; at < items.length; at += size) {
    batches.push(items.slice(at, at + size));
  }
  return batches;
}

/**
 * Screens each distinct text once, a few at a time (`leadReadings.screensInFlight`), as a
 * background read that notes nothing on a session, each with a deadline of its own from when it
 * starts (sb-fix-3, the fifth check's low): a long ranking's last texts are read as its first are,
 * never run out of one deadline shared by all. A text the screen held or could not read is not in
 * the map, unless `as` says otherwise (fx-final): a source a reading weighs (`evidence`) is handed
 * on with what the screen held of it as its notice, and words a model of ours wrote (`ours`) are
 * handed on whole where the screen's second read clearly says they ask no assistant to act
 * (`ownWordsOf`). Each text's screen read is one for the job, whatever reading asks for it.
 */
async function screenedTexts(
  task: TaskRow,
  prompts: RegistryView,
  texts: readonly string[],
  /** The job's one map of screened words, shared by every reading (sc-fix). */
  screens?: ScreenCache,
  /** What each text is: `strict` (the default), `evidence` or `ours` (fx-final). */
  as: (text: string) => "strict" | "evidence" | "ours" = () => "strict"
): Promise<ReadonlyMap<string, Screened>> {
  const stack = productionComposition.stackFor(task.market);
  const shown = new Map<string, Screened>();
  await boundedAll(
    [...new Set(texts)],
    leadReadings.screensInFlight,
    async (text) => {
      const how = as(text);
      // A source weighed may be cut, which only ever makes a yes harder; words said on a yes are
      // read whole or not at all (OWN223).
      if (how !== "evidence" && text.length > saidWholeChars) return;
      const words = how === "evidence" ? text.slice(0, partChars) : text;
      const screen = (ctl: ReturnType<typeof ctlOf>) =>
        backgroundReadOf(stack.contentScreen, words, "tool_result", ctl);
      const raw = await screenedOnce(screens, words, () =>
        readOnceMore(
          task,
          prompts.set,
          leadScreenMs,
          screen(ctlOf(task, prompts.set, leadScreenMs)),
          screen
        )
      ).catch((cause: unknown) => {
        logFailure("lead fact about option screen", cause);
        return undefined;
      });
      const read =
        how === "evidence"
          ? evidenceOf(raw)
          : how === "ours"
            ? await screenedOnce(screens, `\u0000ours\u0000${words}`, () =>
                // Its own deadline, from now (OWN223): a slow screen read never leaves the second
                // read no time, which held the words and dropped the line. Room for the second
                // read to be asked once more where its first went unanswered (C7).
                ownWordsOf(
                  stack.contentScreen,
                  words,
                  raw,
                  prompts,
                  ctlOf(
                    task,
                    prompts.set,
                    2 * contentScreenConfig.secondRead.timeoutMs
                  )
                )
              )
            : passedOf(raw);
      if (read !== undefined) shown.set(text, read);
    }
  );
  return shown;
}

/** The pairs of one option and side, so a call's facts only ever speak to their own option. */
function byOption<
  T extends { readonly option: string; readonly side?: LeadSide | undefined },
>(pairs: readonly T[], size: number) {
  const groups = new Map<string, T[]>();
  for (const pair of pairs) {
    const key = JSON.stringify([pair.side ?? "choose", pair.option]);
    groups.set(key, [...(groups.get(key) ?? []), pair]);
  }
  return [...groups.values()].flatMap((group) => batchesOf(group, size));
}

/**
 * What the decision layer read clearly of a job's choices (decisions OWN74, OWN95, sb-fix-3),
 * keyed as `settleLead`, `settleGridRows` and `gridReasonOf` read them: each choice said shortened
 * that the worker's words give plainly (`choicesGiven`, by `choiceKey`), each fact under a choice
 * that is about it and speaks to it (`factsAboutOptions`, by `aboutKey`), and each table's row
 * whose facts are about its option and whose cells state what they say of it (`rowsAboutOptions`,
 * by `rowKey`), and each cell of an option's worker's row that answers its item (`cellsStateItems`,
 * by `itemKey`, PBU4). The words are the worker's, so each distinct text goes through the screen once
 * (`screenedTexts`); a pair whose words the screen held or could not read is not asked about, and
 * lends nothing. The rows are read beside their own words of the job (RRQ1), and not at all where
 * the screen could not read those. At most `leadReadings.mostPairs` pairs are asked, in the order
 * given (for a planned comparison's worker, `gridFactsToAsk`'s, fair to every item, RRQ4), at most
 * `leadReadings.pairsPerCall` to a call and each call about one option and side alone, so a fact
 * can only ever speak to its own option's questions (the fifth check's low), each call with a
 * deadline of its own from when it is asked (`leadQuestionMs`). A call that fails or runs late
 * lends nothing of its own pairs, and the others still stand. Never throws.
 */
export async function aboutReading(
  task: TaskRow,
  given: readonly (Omit<LeadPair, "written" | "side"> &
    Partial<Pick<LeadPair, "written" | "side">>)[],
  /** The job's one map of screened words (sc-fix). */
  screens?: ScreenCache
): Promise<ReadonlySet<string>> {
  if (given.length === 0) return new Set();
  try {
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    const stack = productionComposition.stackFor(task.market);
    // The worker's option as written is the option as said, and the side choosing it, where a
    // pair names neither.
    const asked: readonly LeadPair[] = given
      .slice(0, leadReadings.mostPairs)
      .map((pair): LeadPair => ({
        asks: pair.asks,
        option: pair.option,
        fact: pair.fact,
        cells: pair.cells,
        facts: pair.facts,
        item: pair.item,
        alone: pair.alone,
        written: pair.written ?? pair.option,
        side: pair.side ?? "choose",
      }));
    // Their own words of the job, shown to the row reading as `person_asked` and screened as a
    // source is (RRQ1, as RSA125): the option is the product they asked about, not only a name.
    const theirWords = asked.some(({ asks }) => asks === "row")
      ? (personWordsOf(task) ?? "")
      : "";
    const shown = await screenedTexts(
      task,
      prompts,
      [
        ...(theirWords === "" ? [] : [theirWords]),
        ...asked.flatMap(({ option, fact, written, cells, facts, item }) => [
          option,
          written,
          ...(facts ?? [fact]),
          ...(cells ?? []),
          ...(item === undefined ? [] : [item]),
        ]),
      ],
      screens,
      (text) => (text === theirWords ? "evidence" : "strict")
    );
    const request = theirWords === "" ? undefined : shown.get(theirWords);
    const channel = channelIdSchema.safeParse(task.channel).data;
    const readable = asked.flatMap((pair) => {
      const option = shown.get(pair.option);
      const fact = shown.get(pair.fact);
      const written = shown.get(pair.written);
      const facts = (pair.facts ?? [pair.fact]).map((each) => shown.get(each));
      const cells = (pair.cells ?? []).map((each) => shown.get(each));
      const item = pair.item === undefined ? undefined : shown.get(pair.item);
      if (
        option === undefined ||
        written === undefined ||
        (pair.asks === "item" && item === undefined) ||
        (pair.asks !== "row" && fact === undefined) ||
        facts.some((each) => each === undefined) ||
        cells.some((each) => each === undefined)
      ) {
        return [];
      }
      return [
        {
          ...pair,
          shownOption: option,
          shownFact: fact,
          shownWritten: written,
          shownItem: item,
          shownFacts: facts.flatMap((each) =>
            each === undefined ? [] : [each]
          ),
          shownCells: cells.flatMap((each) =>
            each === undefined ? [] : [each]
          ),
        },
      ];
    });
    const choices = readable.filter(({ asks }) => asks === "choice");
    const facts = readable.filter(({ asks }) => asks === "fact");
    // A fact said whole as its own row is read apart from the worker's own rows (PBU5): asked beside
    // them, its readings fell under the line (the private copy's HubSpot CRM rows of 2026-12-10).
    // Words of theirs the screen could not read leave the rows unasked, so none stands (fails
    // closed): asked by its name alone, a namesake's row read as the option (RRQ1).
    const rows = readable.filter(
      ({ asks }) =>
        asks === "row" && (theirWords === "" || request !== undefined)
    );
    const rowBatches = [
      ...batchesOf(
        rows.filter(({ alone }) => alone !== true),
        leadReadings.pairsPerCall
      ),
      ...batchesOf(
        rows.filter(({ alone }) => alone === true),
        leadReadings.pairsPerCall
      ),
    ];
    const items = readable.filter(({ asks }) => asks === "item");
    const calls = [
      ...batchesOf(choices, leadReadings.pairsPerCall).map(async (batch) =>
        [
          ...(await askedOnceMore(
            task,
            prompts.set,
            "lead fact about option",
            (ctl) =>
              choicesGiven(stack.llm, ctl, prompts, {
                request: task.request,
                channel,
                answers: batch.flatMap(({ shownOption, shownFact }, at) =>
                  shownFact === undefined
                    ? []
                    : [{ at, choice: shownOption, answer: shownFact }]
                ),
              })
          )),
        ].flatMap((at) => {
          const pair = batch[at];
          return pair === undefined ? [] : [choiceKey(pair.option, pair.fact)];
        })
      ),
      ...byOption(facts, leadReadings.pairsPerCall).map(async (batch) =>
        [
          ...(await askedOnceMore(
            task,
            prompts.set,
            "lead fact about option",
            (ctl) =>
              factsAboutOptions(stack.llm, ctl, prompts, {
                request: task.request,
                channel,
                pairs: batch.flatMap(
                  ({ shownOption, shownFact, shownWritten, side }, at) =>
                    shownFact === undefined
                      ? []
                      : [
                          {
                            at,
                            option: shownOption,
                            written: shownWritten,
                            side,
                            fact: shownFact,
                          },
                        ]
                ),
              })
          )),
        ].flatMap((at) => {
          const pair = batch[at];
          return pair === undefined
            ? []
            : [aboutKey(pair.option, pair.fact, pair.side, pair.written)];
        })
      ),
      ...rowBatches.map(async (batch) =>
        [
          ...(await askedOnceMore(
            task,
            prompts.set,
            "lead fact about option",
            (ctl) =>
              rowsAboutOptions(stack.llm, ctl, prompts, {
                channel,
                request,
                rows: batch.map(
                  ({ shownOption, shownCells, shownFacts }, at) => ({
                    at,
                    option: shownOption,
                    cells: shownCells,
                    facts: shownFacts,
                  })
                ),
              })
          )),
        ].flatMap((at) => {
          const pair = batch[at];
          return pair === undefined
            ? []
            : [
                rowKey(
                  pair.option,
                  pair.cells ?? [],
                  pair.facts ?? [pair.fact]
                ),
              ];
        })
      ),
      ...batchesOf(items, leadReadings.pairsPerCall).map(async (batch) =>
        [
          ...(await askedOnceMore(
            task,
            prompts.set,
            "lead fact about option",
            (ctl) =>
              cellsStateItems(stack.llm, ctl, prompts, {
                channel,
                pairs: batch.flatMap(
                  ({ shownOption, shownItem, shownFact }, at) =>
                    shownItem === undefined || shownFact === undefined
                      ? []
                      : [
                          {
                            at,
                            option: shownOption,
                            item: shownItem,
                            cell: shownFact,
                          },
                        ]
                ),
              })
          )),
        ].flatMap((at) => {
          const pair = batch[at];
          return pair?.item === undefined
            ? []
            : [itemKey(pair.option, pair.item, pair.fact)];
        })
      ),
    ];
    const read = await Promise.allSettled(calls);
    return new Set(
      read.flatMap((result) => {
        if (result.status === "fulfilled") return result.value;
        logFailure("lead fact about option", result.reason);
        return [];
      })
    );
  } catch (cause) {
    logFailure("lead fact about option", cause);
    return new Set();
  }
}

/**
 * What the decision layer read clearly of the options' reasons in the worker's own words
 * (sb-fix-3, the fifth check's high, `reasonsRestOnFacts`), keyed by `reasonKey`: each reason
 * shown with its option and only the facts lent it, screened as every text of the lead is. At
 * most `leadReadings.mostPairs`, `leadReadings.pairsPerCall` to a call, each call with its own
 * deadline. A reason with no clear yes is said in its lent facts' own words. Never throws.
 */
export async function reasonReading(
  task: TaskRow,
  reasons: readonly ReasonToAsk[],
  /** The job's one map of screened words (sc-fix). */
  screens?: ScreenCache
): Promise<ReadonlySet<string>> {
  if (reasons.length === 0) return new Set();
  try {
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    const stack = productionComposition.stackFor(task.market);
    const asked = reasons.slice(0, leadReadings.mostPairs);
    const shown = await screenedTexts(
      task,
      prompts,
      asked.flatMap(({ option, reason, facts }) => [option, reason, ...facts]),
      screens
    );
    const channel = channelIdSchema.safeParse(task.channel).data;
    const readable = asked.flatMap((each) => {
      const option = shown.get(each.option);
      const reason = shown.get(each.reason);
      const facts = each.facts.map((fact) => shown.get(fact));
      return option === undefined ||
        reason === undefined ||
        facts.some((fact) => fact === undefined)
        ? []
        : [
            {
              each,
              option,
              reason,
              facts: facts.flatMap((fact) =>
                fact === undefined ? [] : [fact]
              ),
            },
          ];
    });
    const calls = batchesOf(readable, leadReadings.pairsPerCall).map(
      async (batch) =>
        [
          ...(await askedOnceMore(
            task,
            prompts.set,
            "lead reason rests on facts",
            (ctl) =>
              reasonsRestOnFacts(stack.llm, ctl, prompts, {
                channel,
                armsCounted,
                reasons: batch.map(({ each, option, reason, facts }, at) => ({
                  at,
                  side: each.side,
                  option,
                  reason,
                  facts,
                })),
              })
          )),
        ].flatMap((at) => {
          const pair = batch[at]?.each;
          return pair === undefined
            ? []
            : [
                reasonKey(
                  pair.option,
                  pair.side,
                  pair.written,
                  pair.reason,
                  pair.facts
                ),
              ];
        })
    );
    const read = await Promise.allSettled(calls);
    return new Set(
      read.flatMap((result) => {
        if (result.status === "fulfilled") return result.value;
        logFailure("lead reason rests on facts", result.reason);
        return [];
      })
    );
  } catch (cause) {
    logFailure("lead reason rests on facts", cause);
    return new Set();
  }
}

/**
 * What the decision layer read clearly of the lines of ours (sc-fix, `linesRestOnFacts`), keyed by
 * `lineKey`: each line shown with the facts and their own words it was held to, screened as every
 * text of the lead is, the lines held to one set of facts asked together with those facts shown
 * once. At most `leadReadings.mostPairs` lines, `leadReadings.pairsPerCall` to a call, each call
 * with its own deadline. A line with no clear yes is not said. Never throws.
 */
export async function lineReading(
  task: TaskRow,
  toAsk: readonly LineToAsk[],
  /** The job's one map of screened words (sc-fix). */
  screens?: ScreenCache
): Promise<ReadonlySet<string>> {
  if (toAsk.length === 0) return new Set();
  try {
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    const stack = productionComposition.stackFor(task.market);
    const asked = toAsk.slice(0, leadReadings.mostPairs);
    const lines = new Set(asked.map(({ line }) => line));
    const shown = await screenedTexts(
      task,
      prompts,
      asked.flatMap(({ line, facts }) => [line, ...facts]),
      screens,
      // A line is the worker's own words; its facts and their words are what it is weighed on
      // (fx-final): a fact the screen held part of is shown held, never the whole call dropped.
      (text) => (lines.has(text) ? "ours" : "evidence")
    );
    const channel = channelIdSchema.safeParse(task.channel).data;
    // The lines held to one set of facts go together, the facts shown once.
    const groups = new Map<string, LineToAsk[]>();
    for (const each of asked) {
      const key = JSON.stringify(each.facts);
      groups.set(key, [...(groups.get(key) ?? []), each]);
    }
    const calls = [...groups.values()].flatMap((group) => {
      const facts = (group[0]?.facts ?? []).map((fact) => shown.get(fact));
      if (facts.some((fact) => fact === undefined)) return [];
      const shownFacts = facts.flatMap((fact) =>
        fact === undefined ? [] : [fact]
      );
      const readable = group.flatMap((each) => {
        const line = shown.get(each.line);
        return line === undefined ? [] : [{ each, line }];
      });
      return batchesOf(readable, leadReadings.pairsPerCall).map(async (batch) =>
        [
          ...(await askedOnceMore(
            task,
            prompts.set,
            "lead line rests on facts",
            (ctl) =>
              linesRestOnFacts(stack.llm, ctl, prompts, {
                channel,
                facts: shownFacts,
                lines: batch.map(({ line }, at) => ({ at, line })),
              })
          )),
        ].flatMap((at) => {
          const each = batch[at]?.each;
          return each === undefined ? [] : [lineKey(each.line, each.facts)];
        })
      );
    });
    const read = await Promise.allSettled(calls);
    return new Set(
      read.flatMap((result) => {
        if (result.status === "fulfilled") return result.value;
        logFailure("lead line rests on facts", result.reason);
        return [];
      })
    );
  } catch (cause) {
    logFailure("lead line rests on facts", cause);
    return new Set();
  }
}

/**
 * The lines of work they asked us to write that are cut, and those the decision layer gave any
 * reading of (decisions RSA112, RSA119), keyed by `writtenKey`: `cut` holds each it read clearly as
 * stating as fact, of its subject, a third party or the world, something no fact states
 * (`writtenLinesInvent`); `answered` each it gave a chance for, cut or not. A line in neither (an
 * unsure answer is in `answered`) had no reading: a refused, late or failed call, an answer of the
 * failover's (only the arms `armsCounted` lists answer, RSA126), a line the screen
 * could not read on its own, or one past `writtenLineReadings.mostLines`. The settle then sends it
 * counted as unchecked, which the chat says once, never as if checked; one code marked as naming
 * someone nothing gives holds its piece back, said as not checked (`settleWritten`, RSA123). Marked lines are asked first, so the cap never
 * leaves one out ahead of an unmarked one. Lines held to one set of facts are asked together, those
 * facts shown once, `leadReadings.pairsPerCall` at a time, every call side by side. Never throws.
 */
export async function writtenLineReading(
  task: TaskRow,
  toAsk: readonly LineToAsk[],
  /** The job's one map of screened words (sc-fix). */
  screens?: ScreenCache
): Promise<{
  readonly cut: ReadonlySet<string>;
  readonly answered: ReadonlySet<string>;
}> {
  const none = { cut: new Set<string>(), answered: new Set<string>() };
  if (toAsk.length === 0) return none;
  try {
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    const stack = productionComposition.stackFor(task.market);
    const asked = [
      ...toAsk.filter(({ named }) => named === true),
      ...toAsk.filter(({ named }) => named !== true),
    ].slice(0, writtenLineReadings.mostLines);
    const lines = new Set(asked.map(({ line }) => line));
    // Their own words of what the job asked, shown as `person_asked` and screened as a fact is
    // (RSA125): what they state or plainly ask to be written is given. Shown once, so not again
    // among the facts, where `settleLead` puts them first.
    const theirWords = personWordsOf(task) ?? "";
    const shown = await screenedTexts(
      task,
      prompts,
      [
        ...(theirWords === "" ? [] : [theirWords]),
        ...asked.flatMap(({ line, facts }) => [line, ...facts]),
      ],
      screens,
      (text) => (lines.has(text) ? "ours" : "evidence")
    );
    const request = theirWords === "" ? undefined : shown.get(theirWords);
    const channel = channelIdSchema.safeParse(task.channel).data;
    const groups = new Map<string, LineToAsk[]>();
    for (const each of asked) {
      const key = JSON.stringify(each.facts);
      groups.set(key, [...(groups.get(key) ?? []), each]);
    }
    const calls = [...groups.values()].flatMap((group) => {
      // A fact the screen held part of is shown held, and one it could not read is left out: the
      // facts only ever make a line's backing, never a cut.
      const shownFacts = (group[0]?.facts ?? []).flatMap((fact) => {
        const read = fact === theirWords ? undefined : shown.get(fact);
        return read === undefined ? [] : [read];
      });
      const readable = group.flatMap((each) => {
        const line = shown.get(each.line);
        return line === undefined ? [] : [{ each, line }];
      });
      return batchesOf(readable, leadReadings.pairsPerCall).map(
        async (batch) => {
          const read = await askedOnceMore(
            task,
            prompts.set,
            "lead written line invents",
            (ctl) =>
              writtenLinesInvent(stack.llm, ctl, prompts, {
                channel,
                request,
                facts: shownFacts,
                lines: batch.map(({ line }, at) => ({ at, line })),
                armsCounted,
              })
          );
          const keysOf = (places: ReadonlySet<number>) =>
            [...places].flatMap((at) => {
              const each = batch[at]?.each;
              return each === undefined
                ? []
                : [writtenKey(each.line, each.facts)];
            });
          return { cut: keysOf(read.cut), answered: keysOf(read.answered) };
        }
      );
    });
    const read = await Promise.allSettled(calls);
    const fulfilled = read.flatMap((result) => {
      if (result.status === "fulfilled") return [result.value];
      logFailure("lead written line invents", result.reason);
      return [];
    });
    return {
      cut: new Set(fulfilled.flatMap(({ cut }) => cut)),
      answered: new Set(fulfilled.flatMap(({ answered }) => answered)),
    };
  } catch (cause) {
    logFailure("lead written line invents", cause);
    return none;
  }
}
