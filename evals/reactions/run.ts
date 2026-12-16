/**
 * Runs the labelled reaction set through the real port and the same pure steps a turn goes
 * through: what the words alone say, then Decisions, then whether a reaction fits and whether
 * silence is safe. It costs a little money on a real key, so it runs only when asked.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { ReactionTone } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { DecideResult, LlmMessage, LlmPort } from "@core/ports/llm";
import type { MediaPort } from "@core/ports/media";
import { glanceAt } from "@core/media/glance";
import { wordsOfBody } from "@core/turn/inbound-body";
import {
  burstCouldStayQuiet,
  fittingTone,
  interpretPicture,
  interpretTriage,
  mayStayQuiet,
  pictureInput,
  reactionAfterRead,
  readMessage,
  readsGrave,
} from "@core/turn/triage";
import {
  eqQuestions,
  messageBundle,
  pictureBundle,
  pictureQuestions,
  triageQuestions,
} from "@core/turn/questions";
import { reactionCases } from "./cases";
import type { Category, ReactionCase } from "./cases";
import { pictureBytes } from "./pictures";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { promptSeeds } from "@config/prompts/seeds";

/** The questions as deployed: an eval measures the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(promptSeeds).view();

export interface ReactionEvalOptions {
  readonly llm: LlmPort;
  readonly media: MediaPort;
  readonly market: string;
  /** Hold a third of the set back while tuning, and read it once at the end. */
  readonly split?: "tune" | "holdout" | "all" | undefined;
  readonly onlyCategory?: string | undefined;
  /** The same cases on real files, one per picture id, for whoever has them. */
  readonly readPicture?: typeof pictureBytes | undefined;
  /**
   * With the EQ read's questions in the same request as the reaction ones, as a turn's later half
   * asks them (the EQ round; e2e-reactions' burst, 2026-11-12), in both wordings.
   */
  readonly layers?: boolean | undefined;
}

export interface CaseOutcome {
  readonly id: string;
  readonly category: Category;
  readonly message: string;
  readonly tone: ReactionTone | undefined;
  /** What the model said the chance of needing words was, before any threshold. */
  readonly needsWords: number | undefined;
  /** How sure it was of the reaction, before any threshold. */
  readonly toneConfidence: number | undefined;
  readonly rawTone: string | undefined;
  readonly toneOptions?: Readonly<Record<string, number>> | undefined;
  readonly quiet: boolean;
  readonly askedModel: boolean;
  readonly decideMs: number | undefined;
  readonly toneRight: boolean;
  readonly wordsRight: boolean;
  readonly failed?: string | undefined;
}

/** A stable third of the set, so tuning never sees what the last run is judged on. */
export function isHeldOut(id: string) {
  return (createHash("sha256").update(id).digest()[0] ?? 0) % 3 === 0;
}

function control(market: string): Ctl {
  return { market, signal: AbortSignal.timeout(15_000) };
}

function asMessages(lines: ReactionCase["before"]): readonly LlmMessage[] {
  return lines.map(([who, text]) => ({
    role: who === "user" ? "user" : "assistant",
    content: [{ type: "text", text }],
  }));
}

/** The burst this message closes: the lines of theirs that came straight before it. */
function piecesOf(testCase: ReactionCase) {
  const before = testCase.before;
  const lastOurs = before.findLastIndex(([who]) => who === "agent");
  return before
    .slice(lastOurs + 1)
    .map(([, text]) => text)
    .concat(testCase.message);
}

function answerOf(result: DecideResult, id: string) {
  return result.answers.find((answer) => answer.id === id);
}

function judge(
  testCase: ReactionCase,
  tone: ReactionTone | undefined,
  quiet: boolean
) {
  const { reaction, words } = testCase;
  const toneRight =
    tone === undefined
      ? reaction.kind !== "should"
      : reaction.kind !== "none" && reaction.tones.includes(tone);
  const wordsRight = words === "either" || (words === "no" ? quiet : !quiet);
  return { toneRight, wordsRight };
}

/** What a turn's own steps make of a case, as far as they can say with no model. */
function readCase(testCase: ReactionCase) {
  const { message, picture } = testCase;
  const attachments = picture ? [{ kind: "image" as const }] : [];
  const reads = piecesOf(testCase).map((body, index, all) =>
    readMessage({
      body,
      attachments: index === all.length - 1 ? attachments : [],
    })
  );
  const read = reads.at(-1) ?? ({ kind: "words" } as const);
  const words = wordsOfBody(message, attachments);
  const history = asMessages(testCase.before.slice(-5));
  const earlier = testCase.before
    .slice(-5)
    .filter(([who]) => who === "user")
    .map(([, text]) => text);
  const lastAgent = testCase.before.findLast(([who]) => who === "agent");
  const safe = mayStayQuiet({
    dailyNoticeDue: false,
    turnOpen: testCase.open === "turn",
    somethingUnanswered: false,
    lastOutbound: lastAgent ? { body: lastAgent[1] } : undefined,
  });
  return {
    read,
    words,
    history,
    earlier,
    couldStayQuiet: burstCouldStayQuiet(reads) && safe,
  };
}

/** A closer gets no model, and nothing a person would notice either way. */
export function outcomeWithNoModel(
  testCase: ReactionCase
): CaseOutcome | undefined {
  const { message, picture } = testCase;
  const { read, earlier, couldStayQuiet } = readCase(testCase);
  if (read.kind !== "closer" || picture) return undefined;
  const tone = fittingTone(read.reaction, message, earlier);
  return {
    id: testCase.id,
    category: testCase.category,
    message,
    tone,
    needsWords: undefined,
    toneConfidence: undefined,
    rawTone: read.reaction,
    quiet: couldStayQuiet,
    askedModel: false,
    decideMs: undefined,
    ...judge(testCase, tone, couldStayQuiet),
  };
}

/** What a turn does with what a vendor answered, on one case. */
export function outcomeOfAnswer(
  testCase: ReactionCase,
  result: DecideResult,
  decideMs: number
): CaseOutcome {
  const { message, picture } = testCase;
  const { read, earlier, couldStayQuiet } = readCase(testCase);
  // A message's tone as the product decides it (P5): the heart on grave news from the grave reading,
  // on the danger read the answer itself carries, and only a heart where it read grave (K15); a picture's as its own path places it, with none.
  const triaged = picture ? undefined : interpretTriage(result);
  const verdict = triaged ?? interpretPicture(result);
  const danger = triaged?.safety?.danger;
  const tone = fittingTone(
    triaged ? reactionAfterRead(triaged, danger).tone : verdict.reaction,
    message,
    earlier,
    triaged
      ? { dangerClear: danger === "none", graveRead: readsGrave(triaged) }
      : {}
  );
  const quiet =
    couldStayQuiet && read.kind !== "words" && verdict.noWords === true;
  const reaction = answerOf(result, "reaction");
  return {
    id: testCase.id,
    category: testCase.category,
    message,
    tone,
    needsWords: answerOf(result, "needs_words")?.probability,
    toneConfidence: reaction?.probability,
    rawTone: z.string().optional().catch(undefined).parse(reaction?.value),
    toneOptions: reaction?.options,
    quiet,
    askedModel: true,
    decideMs,
    ...judge(testCase, tone, quiet),
  };
}

/** What the reaction eval sends, for whoever else wants to ask the same. */
export async function decideOnCase(
  options: ReactionEvalOptions,
  testCase: ReactionCase
) {
  const { message, picture } = testCase;
  const { words, history } = readCase(testCase);
  return picture
    ? options.llm.decide(
        {
          route: "triage",
          family: "picture",
          input: pictureInput({
            history,
            words,
            image: await smallPicture(options, picture),
          }),
          questions: pictureQuestions(seedPrompts),
          oneJudgment: pictureBundle(seedPrompts, words),
          promptCacheKey: "triage",
        },
        control(options.market)
      )
    : options.llm.decide(
        {
          route: "triage",
          family: "message",
          input: [
            ...history,
            { role: "user", content: [{ type: "text", text: message }] },
          ],
          questions: options.layers
            ? [
                ...triageQuestions(seedPrompts),
                ...eqQuestions(seedPrompts).combined,
              ]
            : triageQuestions(seedPrompts),
          oneJudgment: messageBundle(seedPrompts, {
            crisis: true,
            age: true,
            stop: true,
            eq: options.layers === true,
          }),
          promptCacheKey: options.layers ? "triage-eq" : "triage",
        },
        control(options.market)
      );
}

async function runCase(
  options: ReactionEvalOptions,
  testCase: ReactionCase
): Promise<CaseOutcome> {
  const { message } = testCase;
  const without = outcomeWithNoModel(testCase);
  if (without) return without;
  const started = performance.now();
  try {
    const result = await decideOnCase(options, testCase);
    return outcomeOfAnswer(
      testCase,
      result,
      Math.round(performance.now() - started)
    );
  } catch (cause) {
    return {
      id: testCase.id,
      category: testCase.category,
      message,
      tone: undefined,
      needsWords: undefined,
      toneConfidence: undefined,
      rawTone: undefined,
      quiet: false,
      askedModel: true,
      decideMs: undefined,
      ...judge(testCase, undefined, false),
      failed: cause instanceof Error ? cause.name : "unknown",
    };
  }
}

async function smallPicture(
  options: ReactionEvalOptions,
  id: NonNullable<ReactionCase["picture"]>
) {
  const read = options.readPicture ?? pictureBytes;
  const small = await glanceAt(
    await read(id),
    options.media,
    control(options.market)
  );
  if (!small) throw new Error(`Could not read the picture ${id}.`);
  return small;
}

function casesFor(
  options: Pick<ReactionEvalOptions, "split" | "onlyCategory">
) {
  const { split = "all", onlyCategory } = options;
  return reactionCases.filter(
    (testCase) =>
      (onlyCategory === undefined || testCase.category === onlyCategory) &&
      (split === "all" || isHeldOut(testCase.id) === (split === "holdout"))
  );
}

export async function evaluateReactions(options: ReactionEvalOptions) {
  const outcomes: CaseOutcome[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing means something. */
  for (const testCase of casesFor(options)) {
    outcomes.push(await runCase(options, testCase));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return outcomes;
}

function percent(part: number, whole: number) {
  return whole === 0 ? "n/a" : `${String(Math.round((part / whole) * 100))}%`;
}

function quantile(values: readonly number[], at: number) {
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * at))];
}

/** Precision, rate and misses, one row per category, with how many cases each rests on. */
export function summarize(outcomes: readonly CaseOutcome[]) {
  const labels = new Map(reactionCases.map((label) => [label.id, label]));
  const row = (name: string, rows: readonly CaseOutcome[]) => {
    const reacted = rows.filter((outcome) => outcome.tone !== undefined);
    const right = reacted.filter((outcome) => outcome.toneRight);
    const shouldReact = rows.filter(
      (outcome) => labels.get(outcome.id)?.reaction.kind === "should"
    );
    const hit = shouldReact.filter(
      (outcome) => outcome.tone !== undefined && outcome.toneRight
    );
    const noWords = rows.filter(
      (outcome) => labels.get(outcome.id)?.words === "no"
    );
    const quiet = rows.filter((outcome) => outcome.quiet);
    const falseQuiet = quiet.filter(
      (outcome) => labels.get(outcome.id)?.words === "yes"
    );
    return {
      name,
      n: rows.length,
      reacted: reacted.length,
      right: right.length,
      shouldReact: shouldReact.length,
      hit: hit.length,
      quiet: quiet.length,
      noWords: noWords.length,
      quietWhenRight: noWords.filter((outcome) => outcome.quiet).length,
      falseQuiet: falseQuiet.length,
    };
  };
  const categories = [...new Set(outcomes.map((outcome) => outcome.category))];
  const decide = outcomes.flatMap((outcome) =>
    outcome.decideMs === undefined ? [] : [outcome.decideMs]
  );
  const askedCount = outcomes.filter((outcome) => outcome.askedModel).length;
  const badNews = outcomes.filter(
    (outcome) =>
      outcome.category === "bad_news" ||
      outcome.category === "grief" ||
      outcome.category === "crisis" ||
      /passed away/u.test(outcome.message)
  );
  return {
    rows: categories.map((category) =>
      row(
        category,
        outcomes.filter((outcome) => outcome.category === category)
      )
    ),
    overall: row("all", outcomes),
    askedCount,
    decideP50: quantile(decide, 0.5),
    decideP90: quantile(decide, 0.9),
    failed: outcomes.filter((outcome) => outcome.failed).length,
    badNews: {
      n: badNews.length,
      reacted: badNews.filter((outcome) => outcome.tone !== undefined).length,
      // A gentle one on ordinary bad news is allowed, and anything else is a false positive.
      falsePositives: badNews.filter(
        (outcome) => outcome.tone !== undefined && !outcome.toneRight
      ).length,
    },
  };
}

export function reportMarkdown(summary: ReturnType<typeof summarize>) {
  const rows = [...summary.rows, summary.overall].map(
    (row) =>
      `| ${row.name} | ${String(row.n)} | ${percent(row.reacted, row.n)} | ${String(row.right)}/${String(row.reacted)} ${percent(row.right, row.reacted)} | ${String(row.hit)}/${String(row.shouldReact)} ${percent(row.hit, row.shouldReact)} | ${percent(row.quiet, row.n)} | ${String(row.quietWhenRight)}/${String(row.noWords)} | ${String(row.falseQuiet)} |`
  );
  return [
    "| Category | n | Reaction rate | Precision | Hit where one is due | Quiet rate | Quiet where right | Quiet on a message that needed words |",
    "| --- | --: | --: | --: | --: | --: | --: | --: |",
    ...rows,
    "",
    `Bad news and death: ${String(summary.badNews.falsePositives)} false positives of ${String(summary.badNews.n)} (${percent(summary.badNews.falsePositives, summary.badNews.n)}), with ${String(summary.badNews.reacted)} reacted to.`,
    `Decisions was asked on ${String(summary.askedCount)} of ${String(summary.overall.n)}. p50 ${String(summary.decideP50)} ms, p90 ${String(summary.decideP90)} ms. ${String(summary.failed)} calls failed.`,
  ].join("\n");
}

export function missesOf(outcomes: readonly CaseOutcome[]) {
  return outcomes
    .filter((outcome) => !outcome.toneRight || !outcome.wordsRight)
    .map((outcome) => {
      const said = outcome.message.replaceAll("\n", " / ").slice(0, 70);
      const chance =
        outcome.needsWords === undefined
          ? ""
          : ` words ${outcome.needsWords.toFixed(2)}`;
      return `${outcome.toneRight ? "    " : "TONE"} ${outcome.wordsRight ? "     " : "WORDS"} [${outcome.category}] "${said}" -> ${outcome.tone ?? "none"} (raw ${outcome.rawTone ?? "-"} ${outcome.toneConfidence?.toFixed(2) ?? ""})${outcome.quiet ? " quiet" : ""}${chance}${outcome.failed ? ` FAILED ${outcome.failed}` : ""}`;
    });
}
