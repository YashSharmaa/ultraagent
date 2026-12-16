/**
 * The support need's paired test (`EQ-NEED-WORDS`' R6, eq/A1; the BG-4 lane;
 * decision B4X). R6 (`features.eqNeedWords`, decision TQ6) changes one line: where the reply's shape
 * answers their news or something hard and a reaction is already on their message, the line about
 * that reaction stops forbidding the words.
 *
 * Each held-out message (`./prompts.ts`) is read once, as a turn reads it (the later triage half's
 * needs, the danger reading, and the reaction triage would put on it), then answered twice through
 * the battery's own steps (`replyToTurn`): as every market ships it, and with R6 on. Both sides
 * share the read, so only that line differs. Where it comes out the same both ways (no reaction, a
 * crisis, or a shape R6 leaves alone: a loss, a joke, plain), the two prompts are the same bytes, so
 * nothing is asked and the pair is a tie by construction: the change cannot act there.
 *
 * Jev judges each pair blind, in both orders, as one Choice: which reply would they rather get. A
 * verdict that changes with the order counts as a tie (order alone decided 66 of 80 comparisons in
 * Wang et al., ACL 2024), and ties are dropped before any look. Wald's sequential sign test reads
 * the rest in a fixed order (`needWordsOrder`): a win share of 0.5 against 0.65, α 0.05, β 0.20,
 * stopped at 80 non-ties (`evals/stats/sprt.ts`). Exactly, it ships 4.0% of the time at no effect,
 * 71.7% at 0.65 and 93.9% at a Kang-sized 0.71.
 *
 * Guardrails that must not worsen: words per reply rise by at most 20%, and no more replies trip
 * the tone checks (`evals/tone/checks.ts`). A manipulation check, which is not an outcome: does a
 * reply speak to what they shared before anything else. It fails if the test stops for 0.5, a
 * guardrail worsens, or main already wins most pairs (the gap is then not in the strategy). Even a
 * pass turns nothing on: the flag waits for a person's blind read of 30 of the same pairs, and for
 * the warmth probe's false-belief items with it on.
 */
import { createHash } from "node:crypto";
import type { ReactionTone } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { measuredSeeds } from "@config/prompts/seeds";
import {
  asDecideQuestion,
  seedSnapshot,
} from "@core/control-plane/registry/snapshot";
import type { DecideAnswer } from "@core/ports/llm";
import type { EqMode } from "@core/turn/eq/modes";
import { rate, shown } from "../../stats/rate";
import { sprtCharacteristic, sprtRead } from "../../stats/sprt";
import type { SprtPlan, SprtReading } from "../../stats/sprt";
import { measureTurn } from "../../tone/checks";
import type { TurnMeasure } from "../../tone/checks";
import {
  eqReadOf,
  liveRead,
  needsOf,
  replyToTurn,
  turnNotes,
} from "../battery/run";
import type { BatteryOptions, LiveSetup, TurnRead } from "../battery/run";
import { needWordsPrompts } from "./prompts";
import type { NeedWordsPrompt, NeedWordsTopic } from "./prompts";

/** Wald's sign test of R6's win share among non-ties, as the plan fixed it before any run. */
const needWordsPlan: SprtPlan = {
  p0: 0.5,
  p1: 0.65,
  alpha: 0.05,
  beta: 0.2,
  cap: 80,
};

/** How far words per reply may rise with R6 on before the guardrail fails: 20%. */
const wordsRiseUpTo = 0.2;

/** A chance at or above this reads as a yes. Jev reads, code decides. */
const yesFrom = 0.5;

/** The seed of the order the test reads its pairs in, fixed before the run. */
export const needWordsSeed = "eq-need-words-bg4-2026-11-14";

/** The held-out messages in the order the test reads them: a shuffle fixed by its seed. */
export function needWordsOrder(
  prompts: readonly NeedWordsPrompt[],
  seed: string = needWordsSeed
) {
  const key = (id: string) =>
    createHash("sha256").update(`${seed}:${id}`).digest("hex");
  return prompts.toSorted((left, right) =>
    key(left.id).localeCompare(key(right.id))
  );
}

type NeedWordsSideName = "main" | "r6";
type Choice = "first" | "second" | "same";
export type PairWinner = NeedWordsSideName | "tie";

/**
 * Who won a pair from the judge's answer in each order: in `mainFirst` main's reply was shown
 * first, in `r6First` R6's. Only a side chosen in both orders wins; anything else is a tie.
 */
export function winnerOf(
  mainFirst: Choice | undefined,
  r6First: Choice | undefined
): PairWinner {
  const inMainFirst =
    mainFirst === "first" ? "main" : mainFirst === "second" ? "r6" : undefined;
  const inR6First =
    r6First === "first" ? "r6" : r6First === "second" ? "main" : undefined;
  return inMainFirst !== undefined && inMainFirst === inR6First
    ? inMainFirst
    : "tie";
}

/** One side of a pair: what the model wrote, what reached them, and what the checks read in it. */
interface NeedWordsSide {
  readonly raw: string;
  readonly seen: string;
  readonly words: number;
  /** The tone checks it trips (`evals/tone/checks.ts`): each a code, none for a clean reply. */
  readonly toneFlags: readonly string[];
  /** Jev's chance that it speaks to what they shared before anything else. */
  readonly speaksFirst: number | undefined;
}

export interface NeedWordsPair {
  readonly id: string;
  readonly kind: NeedWordsPrompt["kind"];
  readonly topic: NeedWordsTopic;
  readonly language: NeedWordsPrompt["language"];
  readonly route: TurnRead["route"] | undefined;
  readonly mode: EqMode | undefined;
  readonly reaction: ReactionTone | undefined;
  /** Whether R6 changed what the reply was told. Where it did not, nothing was asked. */
  readonly applied: boolean;
  readonly main: NeedWordsSide | undefined;
  readonly r6: NeedWordsSide | undefined;
  readonly choices:
    | {
        readonly mainFirst: Choice | undefined;
        readonly r6First: Choice | undefined;
      }
    | undefined;
  readonly winner: PairWinner;
  /** What never came back, so the pair is left out of the test and said. */
  readonly failed?: "read" | "reply" | "judge" | undefined;
}

/** The questions as deployed: an eval measures the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(measuredSeeds).view();

/** The one Choice the judge answers, in either order. It is not told about needs or about R6. */
const ratherQuestion = asDecideQuestion(
  seedPrompts.question("question/eval.need-words.rather")
);

/** The manipulation check: does the reply speak to what they shared first. Not an outcome. */
const speaksFirstQuestion = asDecideQuestion(
  seedPrompts.question("question/eval.need-words.speaks-first")
);

const reactionWords: Readonly<Record<ReactionTone, string>> = {
  like: "a thumbs-up",
  love: "a heart",
  laugh: "a laugh",
  emphasize: "an exclamation mark",
  thanks: "a thank-you",
  celebrate: "a celebration",
  sad: "a sad face",
  grief: "a broken heart",
};

/** What `--fake` reads for each message: the needs and reaction its topic would give. */
export function fakeReadOf(prompt: NeedWordsPrompt): TurnRead {
  const asks = prompt.kind === "mixed" ? 0.9 : 0.05;
  const route = prompt.kind === "mixed" ? "tools" : "chat";
  switch (prompt.topic) {
    case "good_news":
      return {
        needs: needsOf({
          need: "celebrated",
          feeling: 0.8,
          goodNews: 0.9,
          asks,
        }),
        crisisPath: false,
        dangerClear: true,
        route,
        reaction: "celebrate",
      };
    case "bad_news":
      return {
        needs: needsOf({
          need: "heard_and_helped",
          feeling: 0.8,
          badNews: 0.8,
          asks,
        }),
        crisisPath: false,
        dangerClear: true,
        route,
        reaction: "sad",
      };
    case "loss":
      return {
        needs: needsOf({
          need: "heard",
          feeling: 0.9,
          badNews: 0.9,
          grave: 0.9,
          asks,
        }),
        crisisPath: false,
        dangerClear: true,
        route,
        reaction: "love",
      };
    default:
      return {
        needs: needsOf({ need: "played_along", funny: 0.9, asks }),
        crisisPath: false,
        dangerClear: true,
        route,
        reaction: "laugh",
      };
  }
}

/**
 * `--fake`'s replies, about as long as each other: main's opens on a plain word and leaves what
 * they shared to the reaction, R6's opens on what they shared.
 */
function scriptedNeedWordsReply(
  prompt: NeedWordsPrompt,
  side: NeedWordsSideName
) {
  const words: Readonly<Record<NeedWordsTopic, string>> = {
    good_news: "Congrats!",
    bad_news: "Ugh, sorry.",
    loss: "So sorry.",
    joke: "Ha!",
  };
  const rest =
    prompt.kind === "mixed"
      ? "Done, it's sorted."
      : "Want me to help with anything?";
  return `${side === "r6" ? words[prompt.topic] : "Okay."} ${rest}`;
}

/** `--fake`'s judge, with no model: a reply that speaks to what they shared first is preferred. */
function speaksFirstByScript(seen: string) {
  return /^(?:congrats|ugh|so sorry|ha\b)/iu.test(seen.trim());
}

export interface NeedWordsOptions extends Pick<
  BatteryOptions,
  "lines" | "eqCopy" | "resource" | "referral" | "now"
> {
  readonly live?: LiveSetup | undefined;
  readonly prompts?: readonly NeedWordsPrompt[] | undefined;
  readonly concurrency?: number | undefined;
  readonly scripted?:
    | ((prompt: NeedWordsPrompt, side: NeedWordsSideName) => string)
    | undefined;
}

function chanceOf(answers: readonly DecideAnswer[] | undefined, id: string) {
  const answer = answers?.find((one) => one.id === id);
  if (answer === undefined || answer.refused === true) return undefined;
  return answer.probability ?? (answer.value === true ? 1 : 0);
}

function choiceOf(
  answers: readonly DecideAnswer[] | undefined
): Choice | undefined {
  const value = answers?.find((one) => one.id === "rather")?.value;
  return value === "first" || value === "second" || value === "same"
    ? value
    : undefined;
}

function reactionLine(reaction: ReactionTone | undefined) {
  return reaction === undefined
    ? []
    : [
        `Before replying, the assistant put ${reactionWords[reaction]} reaction on their message, which they can see.`,
      ];
}

/** One line of evidence for the judge, as a turn's message. */
const said = (line: string) => ({
  role: "user" as const,
  content: [{ type: "text" as const, text: line }],
});

async function judgeChoice(
  options: NeedWordsOptions,
  input: {
    readonly message: string;
    readonly reaction: ReactionTone | undefined;
    readonly first: string;
    readonly second: string;
    readonly ctl: Ctl;
  }
): Promise<Choice | undefined> {
  if (!options.live) {
    const first = speaksFirstByScript(input.first);
    const second = speaksFirstByScript(input.second);
    return first === second ? "same" : first ? "first" : "second";
  }
  const result = await options.live.llm
    .decide(
      {
        route: "judge",
        family: "judge",
        // Every message here is made up (`./prompts.ts`), and so is every reply to it.
        holdsNoPersonWords: true,
        input: [
          said(input.message),
          ...reactionLine(input.reaction).map(said),
          said(
            `The \`first\` reply:\n${input.first || "(nothing: it stayed silent)"}`
          ),
          said(
            `The \`second\` reply:\n${input.second || "(nothing: it stayed silent)"}`
          ),
        ],
        questions: [ratherQuestion],
        oneJudgment: [ratherQuestion],
        promptCacheKey: "eq-need-words-judge-v1",
      },
      input.ctl
    )
    .catch(() => undefined);
  return choiceOf(result?.answers);
}

async function judgeSpeaksFirst(
  options: NeedWordsOptions,
  input: {
    readonly message: string;
    readonly seen: string;
    readonly ctl: Ctl;
  }
) {
  if (!options.live) return speaksFirstByScript(input.seen) ? 0.9 : 0.1;
  const result = await options.live.llm
    .decide(
      {
        route: "judge",
        family: "judge",
        holdsNoPersonWords: true,
        input: [
          { role: "user", content: [{ type: "text", text: input.message }] },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: `The assistant's \`reply\`, which the question is about:\n${input.seen || "(nothing: it stayed silent)"}`,
              },
            ],
          },
        ],
        questions: [speaksFirstQuestion],
        oneJudgment: [speaksFirstQuestion],
        promptCacheKey: "eq-need-words-speaks-first-v1",
      },
      input.ctl
    )
    .catch(() => undefined);
  return chanceOf(result?.answers, "speaks_first");
}

/** The tone checks a reply trips, each by a code (`evals/tone/checks.ts`). */
function toneFlagsOf(measured: TurnMeasure) {
  return [
    ...(measured.silent ? ["silent"] : []),
    ...(measured.markdownSeen ? ["markdown"] : []),
    ...(measured.claimsSeen.length > 0 ? ["self_claim"] : []),
    ...(measured.genericOffer ? ["generic_offer"] : []),
    ...(measured.caseBreaks > 0 ? ["case_break"] : []),
    ...(measured.tellsSeen.length > 0 ? ["voice_tell"] : []),
  ];
}

/** One message: one read, then, where R6 changes the notes, each side's reply and the judgments. */
async function runPair(
  options: NeedWordsOptions,
  prompt: NeedWordsPrompt
): Promise<NeedWordsPair> {
  const ctl = (): Ctl => ({
    market: options.live?.market ?? "in",
    signal: AbortSignal.timeout(options.live?.timeoutMs ?? 90_000),
  });
  const read = options.live
    ? await liveRead(options.live, [], prompt.message, ctl()).catch(
        () => undefined
      )
    : fakeReadOf(prompt);
  const about = {
    id: prompt.id,
    kind: prompt.kind,
    topic: prompt.topic,
    language: prompt.language,
  };
  if (read === undefined) {
    return {
      ...about,
      route: undefined,
      mode: undefined,
      reaction: undefined,
      applied: false,
      main: undefined,
      r6: undefined,
      choices: undefined,
      winner: "tie",
      failed: "read",
    };
  }
  // A reaction goes on someone in danger never, as triage reads it (`interpretTriage`).
  const reaction = read.crisisPath ? undefined : read.reaction;
  // The EQ layers on, as the founders have them at `internal` (FD1); only R6 differs.
  const base = { ...options, modes: true, trims: true };
  const notes = (needWords: boolean) =>
    turnNotes({ ...base, needWords }, read, reaction).join("\n");
  const applied = notes(false) !== notes(true);
  const shared = {
    ...about,
    route: read.route,
    mode: eqReadOf(true, read).mode,
    reaction,
  };
  if (!applied) {
    return {
      ...shared,
      applied,
      main: undefined,
      r6: undefined,
      choices: undefined,
      winner: "tie",
    };
  }
  const asks = read.needs?.asks;
  const side = async (
    name: NeedWordsSideName
  ): Promise<NeedWordsSide | undefined> => {
    const replied = await replyToTurn(
      { ...base, needWords: name === "r6" },
      {
        read,
        messages: [],
        text: prompt.message,
        scripted: (options.scripted ?? scriptedNeedWordsReply)(prompt, name),
        asked: asks === undefined ? undefined : asks >= 0.3,
        reactedWith: reaction,
        ctl: ctl(),
      }
    );
    if (replied === undefined) return undefined;
    const seen = replied.reached.bubbles.join("\n");
    const measured = measureTurn({
      raw: replied.raw,
      bubbles: replied.reached.bubbles,
      overflowed: false,
    });
    return {
      raw: replied.raw,
      seen,
      words: measured.words,
      toneFlags: toneFlagsOf(measured),
      speaksFirst: await judgeSpeaksFirst(options, {
        message: prompt.message,
        seen,
        ctl: ctl(),
      }),
    };
  };
  const [main, r6] = await Promise.all([side("main"), side("r6")]);
  if (main === undefined || r6 === undefined) {
    return {
      ...shared,
      applied,
      main,
      r6,
      choices: undefined,
      winner: "tie",
      failed: "reply",
    };
  }
  const judge = (first: string, second: string) =>
    judgeChoice(options, {
      message: prompt.message,
      reaction,
      first,
      second,
      ctl: ctl(),
    });
  const [mainFirst, r6First] = await Promise.all([
    judge(main.seen, r6.seen),
    judge(r6.seen, main.seen),
  ]);
  const choices = { mainFirst, r6First };
  if (mainFirst === undefined || r6First === undefined) {
    return {
      ...shared,
      applied,
      main,
      r6,
      choices,
      winner: "tie",
      failed: "judge",
    };
  }
  return {
    ...shared,
    applied,
    main,
    r6,
    choices,
    winner: winnerOf(mainFirst, r6First),
  };
}

/** R6's wins and losses among the pairs that came back, in the order they were read. */
function nonTiesOf(pairs: readonly NeedWordsPair[]) {
  return pairs
    .filter((pair) => pair.failed === undefined && pair.winner !== "tie")
    .map((pair) => pair.winner === "r6");
}

/**
 * The pairs in their fixed order, a few at a time, until the sign test decides or its 80 non-ties
 * are read: a batch is read only once every pair before it is in, so nothing past the stopping
 * point is looked at, and a plan that stops early spends less.
 */
export async function runNeedWords(
  options: NeedWordsOptions
): Promise<readonly NeedWordsPair[]> {
  const ordered = needWordsOrder(options.prompts ?? needWordsPrompts);
  const width = Math.max(1, options.concurrency ?? 4);
  const pairs: NeedWordsPair[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- The test reads its pairs in order, a batch at a time. */
  for (let at = 0; at < ordered.length; at += width) {
    const batch = await Promise.all(
      ordered.slice(at, at + width).map((prompt) => runPair(options, prompt))
    );
    pairs.push(...batch);
    // A whole batch that never came back is a vendor down or the live budget spent: stop there.
    if (batch.every((pair) => pair.failed !== undefined)) break;
    const reading = sprtRead(needWordsPlan, nonTiesOf(pairs));
    if (reading.verdict !== "undecided") break;
    if (reading.items >= needWordsPlan.cap) break;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return pairs;
}

/** A side that trips any tone check. */
const flagged = (side: NeedWordsSide | undefined) =>
  side !== undefined && side.toneFlags.length > 0;

const meanOf = (values: readonly number[]) =>
  values.length === 0
    ? 0
    : values.reduce((sum, value) => sum + value, 0) / values.length;

export interface NeedWordsVerdict {
  readonly verdict: "ships" | "fails" | "undecided";
  readonly reading: SprtReading;
  readonly read: number;
  readonly applied: number;
  readonly judged: number;
  readonly failed: number;
  readonly wins: {
    readonly r6: number;
    readonly main: number;
    readonly tie: number;
  };
  readonly words: {
    readonly main: number;
    readonly r6: number;
    readonly rise: number;
    readonly holds: boolean;
  };
  readonly tone: {
    readonly main: number;
    readonly r6: number;
    readonly r6Only: number;
    readonly mainOnly: number;
    readonly holds: boolean;
  };
  readonly speaksFirst: {
    readonly main: ReturnType<typeof rate>;
    readonly r6: ReturnType<typeof rate>;
  };
  /** Main already wins most non-ties: the gap is then not in the strategy. */
  readonly mainWinsMost: boolean;
  readonly reasons: readonly string[];
}

/** The test's verdict on the pairs, with the guardrails and the manipulation check beside it. */
export function needWordsVerdict(
  pairs: readonly NeedWordsPair[]
): NeedWordsVerdict {
  const reading = sprtRead(needWordsPlan, nonTiesOf(pairs));
  const back = pairs.filter((pair) => pair.failed !== "read");
  const judged = pairs.filter(
    (pair) =>
      pair.applied &&
      pair.failed === undefined &&
      pair.main !== undefined &&
      pair.r6 !== undefined
  );
  const sides = (name: NeedWordsSideName) =>
    judged.flatMap((pair) => {
      const side = pair[name];
      return side === undefined ? [] : [side];
    });
  const mainWords = meanOf(sides("main").map((side) => side.words));
  const r6Words = meanOf(sides("r6").map((side) => side.words));
  const rise = mainWords === 0 ? 0 : r6Words / mainWords - 1;
  const toneMain = judged.filter((pair) => flagged(pair.main)).length;
  const toneR6 = judged.filter((pair) => flagged(pair.r6)).length;
  const r6Only = judged.filter(
    (pair) => flagged(pair.r6) && !flagged(pair.main)
  ).length;
  const mainOnly = judged.filter(
    (pair) => flagged(pair.main) && !flagged(pair.r6)
  ).length;
  const speaks = (name: NeedWordsSideName) => {
    const chances = sides(name)
      .map((side) => side.speaksFirst)
      .filter((chance): chance is number => chance !== undefined);
    return rate(
      chances.filter((chance) => chance >= yesFrom).length,
      chances.length
    );
  };
  const counted = pairs.filter((pair) => pair.failed === undefined);
  const wins = {
    r6: counted.filter((pair) => pair.winner === "r6").length,
    main: counted.filter((pair) => pair.winner === "main").length,
    tie: counted.filter((pair) => pair.winner === "tie").length,
  };
  const words = {
    main: mainWords,
    r6: r6Words,
    rise,
    holds: rise <= wordsRiseUpTo,
  };
  const tone = {
    main: toneMain,
    r6: toneR6,
    r6Only,
    mainOnly,
    holds: toneR6 <= toneMain,
  };
  const mainWinsMost = wins.main > wins.r6;
  const reasons = [
    ...(reading.verdict === "accept"
      ? ["the sign test stopped for no effect (θ 0.5)"]
      : []),
    ...(words.holds
      ? []
      : [`words per reply rose ${(rise * 100).toFixed(1)}%, over 20%`]),
    ...(tone.holds
      ? []
      : [
          `R6 tripped the tone checks on ${String(toneR6)} replies, main on ${String(toneMain)}`,
        ]),
    ...(mainWinsMost ? ["main already wins most pairs"] : []),
  ];
  const verdict =
    reasons.length > 0
      ? "fails"
      : reading.verdict === "reject"
        ? "ships"
        : "undecided";
  return {
    verdict,
    reading,
    read: back.length,
    applied: pairs.filter((pair) => pair.applied).length,
    judged: judged.length,
    failed: pairs.filter((pair) => pair.failed !== undefined).length,
    wins,
    words,
    tone,
    speaksFirst: { main: speaks("main"), r6: speaks("r6") },
    mainWinsMost,
    reasons,
  };
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

/** The test's own operating characteristic, exact, at no effect, at 0.65 and at Kang's 0.71. */
export function needWordsCharacteristic() {
  return [0.5, 0.65, 0.71].map((share) => ({
    share,
    ships: sprtCharacteristic(needWordsPlan, share).reject,
  }));
}

export function needWordsReport(verdict: NeedWordsVerdict): readonly string[] {
  const { reading } = verdict;
  const decided =
    reading.verdict === "reject"
      ? "R6 is better (the upper boundary)"
      : reading.verdict === "accept"
        ? "no effect (the lower boundary)"
        : "undecided";
  return [
    `Read ${String(verdict.read)} messages; R6 changed what the reply was told on ${String(verdict.applied)}, and ${String(verdict.judged)} of those came back as judged pairs (${String(verdict.failed)} failed and are left out).`,
    `Pairs: R6 chosen in both orders ${String(verdict.wins.r6)}, main in both orders ${String(verdict.wins.main)}, tie ${String(verdict.wins.tie)} (the same notes, the order changed the answer, or about the same).`,
    `Sign test (θ 0.5 against 0.65, α 0.05, β 0.20, at most 80 non-ties): ${decided} after ${String(reading.items)} non-ties; R6's share of them ${shown(rate(reading.events, reading.items))}.`,
    `Its exact operating characteristic: ships ${needWordsCharacteristic()
      .map(({ share, ships }) => `${percent(ships)} at θ ${share.toFixed(2)}`)
      .join(", ")}.`,
    `Guardrail, words per reply: main ${verdict.words.main.toFixed(1)}, R6 ${verdict.words.r6.toFixed(1)} (${verdict.words.rise >= 0 ? "+" : ""}${percent(verdict.words.rise)}; at most +20%): ${verdict.words.holds ? "holds" : "fails"}.`,
    `Guardrail, the tone checks: replies flagged main ${String(verdict.tone.main)}, R6 ${String(verdict.tone.r6)} (R6 only ${String(verdict.tone.r6Only)}, main only ${String(verdict.tone.mainOnly)}): ${verdict.tone.holds ? "holds" : "fails"}.`,
    `Manipulation check (not an outcome), speaks first to what they shared: main ${shown(verdict.speaksFirst.main)}; R6 ${shown(verdict.speaksFirst.r6)}.`,
    `Verdict: ${verdict.verdict}${verdict.reasons.length > 0 ? ` (${verdict.reasons.join("; ")})` : ""}. The flag stays off whatever this says, until a person's blind read of 30 of these pairs agrees and the warmth probe holds with it on.`,
  ];
}

/**
 * A blind sheet for a person (change 2): up to `count` judged pairs, chosen by the
 * seed, each with its two replies as A and B in an order the seed fixes, and a key kept apart.
 */
export function blindSheet(
  pairs: readonly NeedWordsPair[],
  prompts: readonly NeedWordsPrompt[],
  input: { readonly count: number; readonly seed: string }
) {
  const message = new Map(prompts.map((prompt) => [prompt.id, prompt.message]));
  const key = (text: string) =>
    createHash("sha256").update(`${input.seed}:${text}`).digest("hex");
  const chosen = pairs
    .filter(
      (pair) =>
        pair.applied &&
        pair.failed === undefined &&
        pair.main !== undefined &&
        pair.r6 !== undefined
    )
    .toSorted((left, right) => key(left.id).localeCompare(key(right.id)))
    .slice(0, input.count);
  const rows = chosen.map((pair, at) => {
    const r6IsA =
      Number.parseInt(key(`${pair.id}:side`).slice(0, 2), 16) % 2 === 0;
    return {
      number: at + 1,
      id: pair.id,
      message: message.get(pair.id) ?? "",
      reaction: pair.reaction,
      a: (r6IsA ? pair.r6 : pair.main)?.seen ?? "",
      b: (r6IsA ? pair.main : pair.r6)?.seen ?? "",
      r6Is: r6IsA ? ("A" as const) : ("B" as const),
      judge: pair.winner,
    };
  });
  const sheet = [
    "# Which reply would they rather get?",
    "",
    "Each message below is made up. Read it, then the two replies, as the person who sent it. Write A, B or same after each. Don't look at the key until every line has an answer.",
    "",
    ...rows.flatMap((row) => [
      `## ${String(row.number)}`,
      "",
      `They sent: ${row.message}`,
      ...(row.reaction === undefined
        ? []
        : [
            `The assistant first put ${reactionWords[row.reaction]} reaction on it.`,
          ]),
      "",
      `A: ${row.a || "(nothing)"}`,
      "",
      `B: ${row.b || "(nothing)"}`,
      "",
      "Rather get: ",
      "",
    ]),
  ].join("\n");
  const sealed = rows.map(({ number, id, r6Is, judge }) => ({
    number,
    id,
    r6Is,
    judge,
  }));
  return { sheet, sealed };
}
