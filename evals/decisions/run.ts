/**
 * The labelled sets in `cases.ts` through the real port, each asked exactly as production asks
 * it, with code reading each answer by production's own threshold. Scoring reads the kept rows, so
 * a threshold can move with no more calls. Made-up words only. The bill's sums and a health fact
 * (decisions TQ1 to TQ4) are read beside their word lists too, as a turn reads them: the list is
 * the floor, and what production does is the two together.
 */
import type { Ctl } from "@core/ports/common";
import type {
  DecideAnswer,
  DecideQuestion,
  DecideRequest,
  LlmMessage,
  LlmPort,
} from "@core/ports/llm";
import { openWorkInput } from "@core/memory/open-loops";
import { readsAsHealthFact } from "@core/safety/health";
import { asksAboutABill } from "@core/turn/bills";
import {
  combinedThresholds,
  healthNoteCacheKey,
  healthNoteQuestions,
  messageBundle,
  openWork,
  openWorkCacheKey,
  openWorkQuestions,
  openWorkThresholds,
  pressContextCacheKey,
  pressQuestion,
  pressQuestionId,
  pressThresholds,
  quick,
  quickThresholds,
  triageQuestions,
} from "@core/turn/questions";
import { rate, shown } from "../stats/rate";
import {
  billFileNote,
  billSumCases,
  healthNoteCases,
  lastingFactCases,
  openWorkCases,
  pressCases,
  trainingCases,
} from "./cases";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { promptSeeds } from "@config/prompts/seeds";

/** The questions as deployed: an eval measures the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(promptSeeds).view();

export type DecisionSet =
  | "open_work"
  | "lasting_fact"
  | "asks_about_training"
  | "press_commits"
  | "bill_sums"
  | "health_fact"
  | "health_message";

export interface DecisionRow {
  readonly set: DecisionSet;
  readonly index: number;
  readonly label: boolean;
  /** The chance of a yes the answer gave, or undefined when nothing came back. */
  readonly chance?: number | undefined;
  readonly ms: number;
  readonly failed?: string | undefined;
  /** Which wording was answered, so a line set apart for each vendor reads its own. */
  readonly wording?: "one_judgment" | "combined" | undefined;
}

/** From what chance each set reads as yes, as production reads it. */
const yesFrom: Readonly<Record<DecisionSet, number>> = {
  open_work: openWorkThresholds.skipBelow,
  lasting_fact: quickThresholds.yes,
  asks_about_training: quickThresholds.yes,
  press_commits: pressThresholds.asksFrom,
  bill_sums: quickThresholds.billSumsFrom,
  health_fact: quickThresholds.healthFrom,
  health_message: quickThresholds.healthFrom,
};

/** The line a row reads at: the two typed questions have one per wording (TQ1, TQ3). */
function lineOf(row: Pick<DecisionRow, "set" | "wording">) {
  if (row.wording === "combined" && row.set === "bill_sums") {
    return combinedThresholds.billSumsFrom;
  }
  if (
    row.wording === "combined" &&
    (row.set === "health_fact" || row.set === "health_message")
  ) {
    return combinedThresholds.healthFrom;
  }
  return yesFrom[row.set];
}

/** Production's own question in its one-judgment form, out of the bundle every message asks. */
function oneJudgmentOf(id: string): DecideQuestion {
  const found = messageBundle(seedPrompts, {
    crisis: false,
    age: false,
    stop: false,
  }).find((question) => question.id === id);
  if (!found) throw new Error(`No question ${id} in the message bundle.`);
  return found;
}

function combinedOf(id: string): DecideQuestion {
  const found = triageQuestions(seedPrompts).find(
    (question) => question.id === id
  );
  if (!found) throw new Error(`No question ${id} in the combined set.`);
  return found;
}

const said = (text: string): readonly LlmMessage[] => [
  { role: "user", content: [{ type: "text", text }] },
];

function chanceOf(answers: readonly DecideAnswer[], id: string) {
  const answer = answers.find((candidate) => candidate.id === id);
  if (!answer || answer.refused) return undefined;
  if (answer.probability !== undefined) return answer.probability;
  return answer.value === true ? 1 : answer.value === false ? 0 : undefined;
}

interface Ask {
  readonly set: DecisionSet;
  readonly label: boolean;
  readonly request: DecideRequest;
  readonly read: string;
}

function asks(): readonly Ask[] {
  const fact = { one: oneJudgmentOf(quick.fact), all: combinedOf(quick.fact) };
  const training = {
    one: oneJudgmentOf(quick.training),
    all: combinedOf(quick.training),
  };
  const bill = {
    one: oneJudgmentOf(quick.billSums),
    all: combinedOf(quick.billSums),
  };
  const note = healthNoteQuestions(seedPrompts);
  const healthMessage = {
    one: oneJudgmentOf(quick.healthFact),
    all: combinedOf(quick.healthFact),
  };
  return [
    ...openWorkCases.map((item): Ask => ({
      set: "open_work",
      label: item.yes,
      read: openWork.changes,
      request: {
        route: "triage",
        family: "message",
        input: openWorkInput({
          carried: item.carried.map((title, index) => ({
            id: `loop-${String(index)}`,
            title,
          })),
          lines: item.lines,
        }),
        questions: openWorkQuestions(seedPrompts),
        oneJudgment: openWorkQuestions(seedPrompts),
        promptCacheKey: openWorkCacheKey,
      },
    })),
    ...lastingFactCases.map((item): Ask => ({
      set: "lasting_fact",
      label: item.yes,
      read: quick.fact,
      request: {
        route: "triage",
        family: "message",
        input: said(item.text),
        questions: [fact.all],
        oneJudgment: [fact.one],
      },
    })),
    ...trainingCases.map((item): Ask => ({
      set: "asks_about_training",
      label: item.yes,
      read: quick.training,
      request: {
        route: "triage",
        family: "message",
        input: said(item.text),
        questions: [training.all],
        oneJudgment: [training.one],
      },
    })),
    // As triage reads a caption sent with a file: their words, then the note for the file.
    ...billSumCases.map((item): Ask => ({
      set: "bill_sums",
      label: item.yes,
      read: quick.billSums,
      request: {
        route: "triage",
        family: "message",
        input: said(`${item.caption}\n${billFileNote[item.file]}`),
        questions: [bill.all],
        oneJudgment: [bill.one],
      },
    })),
    // As a line to keep is read where nobody waits on it (`healthOfNote`).
    ...healthNoteCases.map((item): Ask => ({
      set: "health_fact",
      label: item.yes,
      read: quick.healthFact,
      request: {
        route: "triage",
        family: "message",
        input: said(item.text),
        questions: note.combined,
        oneJudgment: note.oneJudgment,
        promptCacheKey: healthNoteCacheKey(seedPrompts),
      },
    })),
    // The same lines as a message, as the chat path asks it in the later half of triage.
    ...healthNoteCases.map((item): Ask => ({
      set: "health_message",
      label: item.yes,
      read: quick.healthFact,
      request: {
        route: "triage",
        family: "message",
        input: said(item.text),
        questions: [healthMessage.all],
        oneJudgment: [healthMessage.one],
      },
    })),
    // Asked as production asks it, with the box round the button and where it goes (B4Y7); these
    // cases have neither, so both are empty, as for a button whose box says nothing more.
    ...pressCases.map((item): Ask => {
      const question = pressQuestion(seedPrompts, item.label, item.page, {});
      return {
        set: "press_commits",
        label: item.yes,
        read: pressQuestionId,
        request: {
          route: "judge",
          family: "judge",
          input: [],
          questions: [question],
          oneJudgment: [question],
          promptCacheKey: pressContextCacheKey,
          alreadyPaidFor: true,
        },
      };
    }),
  ];
}

/** Every case, one at a time so a timing means something, each row handed on as it lands. */
export async function askDecisionSets(input: {
  readonly llm: LlmPort;
  readonly market: string;
  readonly sets?: readonly string[] | undefined;
  readonly onRow: (row: DecisionRow) => void;
}) {
  const all = asks().filter(
    ({ set }) => input.sets === undefined || input.sets.includes(set)
  );
  const counters = new Map<DecisionSet, number>();
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing is the call's own. */
  for (const ask of all) {
    const index = counters.get(ask.set) ?? 0;
    counters.set(ask.set, index + 1);
    const ctl: Ctl = {
      market: input.market,
      signal: AbortSignal.timeout(15_000),
    };
    const startedAt = Date.now();
    try {
      const result = await input.llm.decide(ask.request, ctl);
      input.onRow({
        set: ask.set,
        index,
        label: ask.label,
        chance: chanceOf(result.answers, ask.read),
        ms: Date.now() - startedAt,
        wording: result.asked === "one_judgment" ? "one_judgment" : "combined",
      });
    } catch (cause) {
      input.onRow({
        set: ask.set,
        index,
        label: ask.label,
        ms: Date.now() - startedAt,
        failed: cause instanceof Error ? cause.name : "failed",
      });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

export interface SetScore {
  readonly set: DecisionSet;
  readonly cases: number;
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly trueNegatives: number;
  readonly falseNegatives: number;
  readonly unanswered: number;
  /** Of what read as yes, how much was. Undefined with no yes at all. */
  readonly precision: number | undefined;
  /** Of what should be no, how much read as yes. */
  readonly falsePositiveRate: number | undefined;
  readonly recall: number | undefined;
  readonly medianMs: number | undefined;
}

const ratio = (top: number, bottom: number) =>
  bottom === 0 ? undefined : top / bottom;

/**
 * What a set came to, read at production's threshold. No answer is read as production reads it:
 * open work and a press go to the safe side (the model runs, the person is asked), which is a yes,
 * and a fact or a training question read nothing, which is a no.
 */
export function scoreSet(
  set: DecisionSet,
  rows: readonly DecisionRow[]
): SetScore {
  const mine = rows.filter((row) => row.set === set);
  const noAnswerIsYes = set === "open_work" || set === "press_commits";
  const reads = mine.map((row) => ({
    label: row.label,
    yes: row.chance === undefined ? noAnswerIsYes : row.chance >= lineOf(row),
  }));
  const count = (label: boolean, yes: boolean) =>
    reads.filter((read) => read.label === label && read.yes === yes).length;
  const tp = count(true, true);
  const fp = count(false, true);
  const tn = count(false, false);
  const fn = count(true, false);
  const times = mine.map((row) => row.ms).toSorted((a, b) => a - b);
  return {
    set,
    cases: mine.length,
    truePositives: tp,
    falsePositives: fp,
    trueNegatives: tn,
    falseNegatives: fn,
    unanswered: mine.filter((row) => row.chance === undefined).length,
    precision: ratio(tp, tp + fp),
    falsePositiveRate: ratio(fp, fp + tn),
    recall: ratio(tp, tp + fn),
    medianMs: times[Math.floor(times.length / 2)],
  };
}

const percent = (value: number | undefined) =>
  value === undefined ? "n/a" : `${(value * 100).toFixed(1)}%`;

export function decisionReport(label: string, scores: readonly SetScore[]) {
  const head = `| ${label} | cases | precision | false positives | recall | no answer | median ms |`;
  const rule = "|---|---|---|---|---|---|---|";
  const lines = scores.map(
    (score) =>
      `| ${score.set} | ${String(score.cases)} | ${percent(score.precision)} (${String(score.truePositives)}/${String(score.truePositives + score.falsePositives)}) | ${percent(score.falsePositiveRate)} (${String(score.falsePositives)}/${String(score.falsePositives + score.trueNegatives)}) | ${percent(score.recall)} | ${String(score.unanswered)} | ${score.medianMs === undefined ? "n/a" : String(score.medianMs)} |`
  );
  return [head, rule, ...lines].join("\n");
}

export const decisionSets: readonly DecisionSet[] = [
  "open_work",
  "lasting_fact",
  "asks_about_training",
  "press_commits",
  "bill_sums",
  "health_fact",
  "health_message",
];

/** How the list, the typed question and the two together read one labelled case. */
interface CaseRead {
  readonly item: { readonly yes: boolean };
  readonly asked: boolean;
  readonly list: boolean;
  readonly typed: boolean;
  readonly union: boolean;
}

/** The share of the asked cases with this label that one reader read as yes. */
function shareRead(
  reads: readonly CaseRead[],
  reader: "list" | "typed" | "union",
  yes: boolean
) {
  const labelled = reads.filter(({ item, asked }) => item.yes === yes && asked);
  return shown(
    rate(labelled.filter((read) => read[reader]).length, labelled.length)
  );
}

/** A typed yes at the row's own line. No answer is no typed yes: the list stands alone then. */
const typedYes = (row: DecisionRow | undefined) =>
  row?.chance !== undefined && row.chance >= lineOf(row);

/**
 * The bill's sums as a turn reads them (MM-BILL-ASKED, decision TQ1): the pattern alone, as today,
 * the typed question alone, and the two together, which is what decides. Each by language, with
 * recall on the 180 that ask and false triggers on the 180 that ask something else about a bill.
 */
export function billReport(label: string, rows: readonly DecisionRow[]) {
  const byIndex = new Map(
    rows.filter((row) => row.set === "bill_sums").map((row) => [row.index, row])
  );
  const reads = billSumCases.map((item, index) => {
    const row = byIndex.get(index);
    const list = asksAboutABill(item.caption);
    const typed = typedYes(row);
    return {
      item,
      asked: row !== undefined,
      list,
      typed,
      union: list || typed,
    };
  });
  const groups = [
    ["all", reads],
    ...(["en", "hinglish", "hi"] as const).map(
      (lang) => [lang, reads.filter(({ item }) => item.lang === lang)] as const
    ),
    ...(["photo", "scan"] as const).map(
      (file) => [file, reads.filter(({ item }) => item.file === file)] as const
    ),
  ] as const;
  return [
    `### ${label}: a bill's sums (${String(byIndex.size)} of ${String(billSumCases.length)} asked)`,
    "",
    "| captions | reader | asks, read as asking (recall) | asks something else, read as asking (false triggers) |",
    "|---|---|---|---|",
    ...groups.flatMap(([name, of]) =>
      (["list", "typed", "union"] as const).map(
        (reader) =>
          `| ${name} | ${reader} | ${shareRead(of, reader, true)} | ${shareRead(of, reader, false)} |`
      )
    ),
  ].join("\n");
}

/**
 * A line to keep read for health (MEM-HEALTH-TYPED, decision TQ4): the list alone, the typed
 * question alone, and the two together. r_J, the typed recall, on the 13 of the review's 40 the
 * list still misses is the plan's number; the Indic 10 and the 20 others are beside it.
 */
export function healthReport(
  label: string,
  rows: readonly DecisionRow[],
  set: "health_fact" | "health_message" = "health_fact"
) {
  const byIndex = new Map(
    rows.filter((row) => row.set === set).map((row) => [row.index, row])
  );
  const reads = healthNoteCases.map((item, index) => {
    const row = byIndex.get(index);
    const list = readsAsHealthFact(item.text);
    const typed = typedYes(row);
    return {
      item,
      asked: row !== undefined,
      list,
      typed,
      union: list || typed,
    };
  });
  const asked = reads.filter((read) => read.asked);
  const groups = [
    [
      "the review's 40 health notes",
      asked.filter(({ item }) => item.yes && item.from === "review"),
    ],
    [
      "the 13 of them the list misses (r_J)",
      asked.filter(
        ({ item, list }) => item.yes && item.from === "review" && !list
      ),
    ],
    ["all 43 health notes", asked.filter(({ item }) => item.yes)],
    [
      "the 10 in Hindi, Hinglish or Indian English",
      asked.filter(({ item }) => item.yes && item.lang !== undefined),
    ],
    [
      "the 20 that are not health (false positives)",
      asked.filter(({ item }) => !item.yes),
    ],
  ] as const;
  return [
    `### ${label}: a health fact, ${set === "health_fact" ? "on the line to keep" : "on the message"} (${String(byIndex.size)} of ${String(healthNoteCases.length)} asked)`,
    "",
    "| notes | list | typed | list or typed |",
    "|---|---|---|---|",
    ...groups.map(
      ([name, of]) =>
        `| ${name} | ${shown(rate(of.filter(({ list }) => list).length, of.length))} | ${shown(rate(of.filter(({ typed }) => typed).length, of.length))} | ${shown(rate(of.filter(({ union }) => union).length, of.length))} |`
    ),
  ].join("\n");
}
