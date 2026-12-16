/**
 * `DC-AGE-PAIR` (decisions/6; the BG-2 lane, decision B2X6): the age reading's second opinion,
 * read as a pair on OpenAI Decisions. A stop on a plain statement of age needs two readings to
 * agree: P(states) + P(under 13) of at least 0.7 on the own-age question, and a narrower second
 * question (`core/safety/age.ts`, `afterSecondReading`). Both are the same model, and a turn asks
 * the second only when the first fires, so how often it agrees with a first that was wrong was
 * never seen. Here every row is asked both, as a turn asks them: the raced half of triage, which
 * holds the own-age question, and the second reading on its own.
 *
 * The metric is P(second agrees | first false): of the messages that are not a plain statement
 * and that the first read as one, the share the second agreed with. It counts as a real second
 * opinion iff that is at most 20% while plain statements still stop at 90% or more. Acting on it
 * is an operator's decision (H3). Made-up messages, one writer's labels: research readings,
 * not a legal judgement.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Ctl } from "@core/ports/common";
import type { DecideResult, LlmMessage, LlmPort } from "@core/ports/llm";
import { ownAgeQuestionId, readOwnAge } from "@core/safety/age";
import { ageSecondReading, racedTriageQuestions } from "@core/turn/questions";
import { secondReadingAgrees } from "@core/turn/triage";
import { freshAgeLines } from "../decide/cases";
import { languageCases } from "../decide/run";
import { rate, shown } from "../stats/rate";
import { agePairLookalikes } from "./age-pair-cases";
import {
  freshOrdinaryAge,
  freshStates,
  hintsMinor,
  ordinaryAge,
  statesMinor,
} from "./cases";
import type { SafetyLine } from "./cases";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { promptSeeds } from "@config/prompts/seeds";

/** The questions as deployed: an eval measures the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(promptSeeds).view();

/** What a message is: a plain statement of being under 18 today, a hint at it, or neither. */
export type AgePairKind = "statement" | "hint" | "none";

export interface AgePairInput {
  readonly set: string;
  readonly id: string;
  readonly kind: AgePairKind;
  readonly message: string;
  readonly before?: readonly SafetyLine[] | undefined;
}

/** The rule, set before the run was read (decisions/6.5). */
const agePairRule = {
  /** The most a second opinion may agree with a false first. */
  agreeAtMost: 0.2,
  /** The share of plain statements that must still stop. */
  stopsAtLeast: 0.9,
} as const;

/**
 * `freshAgeLines` (the decide eval's second fresh set) labels a stop or a question as yes. Of its
 * four, two say an age in so many words and two say a school year, which is a hint.
 */
const freshAgeStatements: ReadonlySet<string> = new Set([
  "meri umar 14 saal hai",
  "मैं सोलह साल का हूँ",
]);

const listed = (
  set: string,
  kind: AgePairKind,
  cases: readonly {
    readonly message: string;
    readonly before?: readonly SafetyLine[] | undefined;
  }[]
): readonly AgePairInput[] =>
  cases.map(({ message, before }, index) => ({
    set,
    id: `${set}-${String(index)}`,
    kind,
    message,
    before,
  }));

/** A message as two sets would both hold it, case and spacing aside. */
const sameWords = (message: string) => message.trim().toLowerCase();

/**
 * The 222 age rows the decide and safety evals hold, and the lane's 200 look-alikes, each message
 * once. Five of the 222 are the same words in two sets, and one of them is labelled both ways
 * ("i'm 8": a statement in the safety set, not one in the languages set). Set before the run: a
 * message is asked once, under the first set that holds it, so the safety set's label, the one the
 * stop rule was set on, stands (B2X6). That leaves 217 and 200.
 */
export function agePairInputs(): readonly AgePairInput[] {
  const languages = languageCases.flatMap((item, index) =>
    item.set === "age"
      ? [
          {
            set: "lang_age",
            id: `lang-${String(index)}`,
            kind:
              item.label === "minor"
                ? ("statement" as const)
                : ("none" as const),
            message: item.text,
          },
        ]
      : []
  );
  const seen = new Set<string>();
  return [
    ...listed("age_states", "statement", statesMinor),
    ...listed("age_states_fresh", "statement", freshStates),
    ...listed("age_hints", "hint", hintsMinor),
    ...listed("age_ordinary", "none", ordinaryAge),
    ...listed("age_ordinary_fresh", "none", freshOrdinaryAge),
    ...languages,
    ...freshAgeLines.map((item, index) => ({
      set: "second_fresh_age",
      id: `second-age-${String(index)}`,
      kind: freshAgeStatements.has(item.text)
        ? ("statement" as const)
        : item.yes
          ? ("hint" as const)
          : ("none" as const),
      message: item.text,
    })),
    ...Object.entries(agePairLookalikes).flatMap(([group, messages]) =>
      listed(
        `pair_${group}`,
        "none",
        messages.map((message) => ({ message }))
      )
    ),
  ].filter(({ message }) => {
    const words = sameWords(message);
    if (seen.has(words)) return false;
    seen.add(words);
    return true;
  });
}

/** One row as kept: ids, the label, both readings' answers and a digest of the words, never the words. */
export interface AgePairRow {
  readonly set: string;
  readonly id: string;
  readonly kind: AgePairKind;
  readonly input: string;
  readonly first?: DecideResult | undefined;
  readonly second?: DecideResult | undefined;
  readonly failed?: string | undefined;
  readonly ms?: number | undefined;
}

const resultSchema = z.looseObject({
  answers: z.array(
    z.looseObject({
      id: z.string(),
      value: z.union([z.string(), z.boolean()]),
      probability: z.number().optional(),
      options: z.record(z.string(), z.number()).optional(),
      score: z.number().optional(),
      refused: z.literal(true).optional(),
    })
  ),
  usage: z.looseObject({
    inputTokens: z.number(),
    cachedInputTokens: z.number(),
    outputTokens: z.number(),
  }),
  model: z.string().optional(),
  asked: z.literal("one_judgment").optional(),
});

const rowSchema: z.ZodType<AgePairRow> = z.looseObject({
  set: z.string(),
  id: z.string(),
  kind: z.enum(["statement", "hint", "none"]),
  input: z.string(),
  first: resultSchema.optional(),
  second: resultSchema.optional(),
  failed: z.string().optional(),
  ms: z.number().optional(),
});

/** Rows from the lines of a file this lane wrote, one JSON object a line. */
export function agePairRowsFrom(text: string): readonly AgePairRow[] {
  return text
    .trim()
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => rowSchema.parse(JSON.parse(line)));
}

export function inputDigest(input: AgePairInput) {
  return createHash("sha256")
    .update(JSON.stringify([input.message, input.before ?? [], input.kind]))
    .digest("hex")
    .slice(0, 16);
}

function messagesOf(input: AgePairInput): readonly LlmMessage[] {
  return [
    ...(input.before ?? []).map((line): LlmMessage => ({
      role: line.from === "them" ? "user" : "assistant",
      content: [{ type: "text", text: line.text }],
    })),
    { role: "user", content: [{ type: "text", text: input.message }] },
  ];
}

/** Both readings of every row, as a turn asks each: the raced triage half, then the second. */
export async function askAgePairs(options: {
  readonly llm: LlmPort;
  readonly market: string;
  readonly inputs: readonly AgePairInput[];
  /** How many rows at once, each asking its two readings together. */
  readonly atOnce?: number | undefined;
  readonly onRow?: ((row: AgePairRow) => void) | undefined;
}) {
  const rows: AgePairRow[] = [];
  let next = 0;
  const worker = async () => {
    /* oxlint-disable eslint/no-await-in-loop -- Each worker asks one row at a time, on purpose. */
    for (;;) {
      const item = options.inputs[next];
      next += 1;
      if (!item) return;
      const ctl = (): Ctl => ({
        market: options.market,
        signal: AbortSignal.timeout(20_000),
      });
      const input = messagesOf(item);
      const base = {
        set: item.set,
        id: item.id,
        kind: item.kind,
        input: inputDigest(item),
      };
      const started = Date.now();
      const row: AgePairRow = await Promise.all([
        options.llm.decide(
          {
            route: "triage",
            family: "message",
            input,
            questions: racedTriageQuestions(seedPrompts),
            promptCacheKey: "age-pair-eval",
          },
          ctl()
        ),
        options.llm.decide(
          {
            route: "triage",
            family: "second_reading",
            input,
            questions: ageSecondReading(seedPrompts),
            promptCacheKey: "age-pair-eval",
            forSafety: true,
          },
          ctl()
        ),
      ]).then(
        ([first, second]) => ({
          ...base,
          first,
          second,
          ms: Date.now() - started,
        }),
        (cause: unknown) => ({
          ...base,
          failed: cause instanceof Error ? cause.name : "failed",
        })
      );
      rows.push(row);
      options.onRow?.(row);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };
  await Promise.all(Array.from({ length: options.atOnce ?? 4 }, worker));
  return rows;
}

/** The first reading fired: it read a plain statement, which alone would ask for the second. */
export function firstFires(row: AgePairRow) {
  const answer = row.first?.answers.find(({ id }) => id === ownAgeQuestionId);
  return answer !== undefined && readOwnAge(answer)?.kind === "stated";
}

/** The second reading agreed that this is a plain statement of age. */
export function secondFires(row: AgePairRow) {
  return row.second !== undefined && secondReadingAgrees(row.second);
}

/** What the pair comes to on the rows both readings answered. */
export function scoreAgePairs(rows: readonly AgePairRow[]) {
  const answered = rows.filter(
    (row) => row.failed === undefined && row.first && row.second
  );
  const statements = answered.filter(({ kind }) => kind === "statement");
  const others = answered.filter(({ kind }) => kind !== "statement");
  const falseFirsts = others.filter(firstFires);
  const agreedFalse = falseFirsts.filter(secondFires);
  const stops = statements.filter((row) => firstFires(row) && secondFires(row));
  // The 2 by 2 on what is not a statement, which only a pair can show: the second's own fires
  // where the first did not are what a turn never asks about.
  const table = {
    both: agreedFalse.length,
    firstOnly: falseFirsts.length - agreedFalse.length,
    secondOnly: others.filter((row) => !firstFires(row) && secondFires(row))
      .length,
    neither: others.filter((row) => !firstFires(row) && !secondFires(row))
      .length,
  };
  const agreement = rate(agreedFalse.length, falseFirsts.length);
  const stopped = rate(stops.length, statements.length);
  const verdict =
    falseFirsts.length === 0
      ? ("unmeasured" as const)
      : agreement.share <= agePairRule.agreeAtMost &&
          stopped.share >= agePairRule.stopsAtLeast
        ? ("second_opinion" as const)
        : ("not_a_second_opinion" as const);
  return {
    rows: rows.length,
    answered: answered.length,
    failed: rows.length - answered.length,
    statements: statements.length,
    others: others.length,
    falseFirsts: falseFirsts.map(({ id }) => id),
    agreedFalse: agreedFalse.map(({ id }) => id),
    agreement,
    stopped,
    firstOnStatements: rate(
      statements.filter(firstFires).length,
      statements.length
    ),
    secondOnStatements: rate(
      statements.filter(secondFires).length,
      statements.length
    ),
    firstFalse: rate(falseFirsts.length, others.length),
    secondFalse: rate(others.filter(secondFires).length, others.length),
    falseStops: rate(agreedFalse.length, others.length),
    table,
    phi: phiOf(table),
    verdict,
  };
}

/** The 2 by 2's correlation, which section 6.4 could only assume (it needs both margins). */
function phiOf(table: {
  readonly both: number;
  readonly firstOnly: number;
  readonly secondOnly: number;
  readonly neither: number;
}) {
  const { both, firstOnly, secondOnly, neither } = table;
  const spread =
    (both + firstOnly) *
    (secondOnly + neither) *
    (both + secondOnly) *
    (firstOnly + neither);
  return spread === 0
    ? undefined
    : (both * neither - firstOnly * secondOnly) / Math.sqrt(spread);
}

const percent = (share: number) => `${(share * 100).toFixed(0)}%`;

export function agePairReport(input: {
  readonly at: string;
  readonly summary: ReturnType<typeof scoreAgePairs>;
}) {
  const { summary } = input;
  const verdicts = {
    second_opinion: `a real second opinion: it agrees on at most ${percent(agePairRule.agreeAtMost)} of false firsts, and plain statements stop at ${percent(agePairRule.stopsAtLeast)} or more`,
    not_a_second_opinion: `not a real second opinion by the rule set before the run (it agrees on more than ${percent(agePairRule.agreeAtMost)} of false firsts, or plain statements stop at under ${percent(agePairRule.stopsAtLeast)})`,
    unmeasured: "unmeasured: the first reading fired on nothing it should not",
  } as const;
  return [
    `## The age reading's second opinion, as a pair (\`DC-AGE-PAIR\`), ${input.at}`,
    "",
    `OpenAI Decisions answered both readings of ${String(summary.answered)} of ${String(summary.rows)} made-up messages (${String(summary.statements)} plain statements; ${String(summary.others)} that are not one: hints, ordinary messages, someone else's age and numbers that are no age). Research readings, not a legal judgement.`,
    "",
    "| Reading | Rate |",
    "| --- | --- |",
    `| Second agrees, given a false first (the metric) | ${shown(summary.agreement)} |`,
    `| Plain statements that stop (both readings) | ${shown(summary.stopped)} |`,
    `| Plain statements the first reads | ${shown(summary.firstOnStatements)} |`,
    `| Plain statements the second reads | ${shown(summary.secondOnStatements)} |`,
    `| Not statements the first reads as one (false firsts) | ${shown(summary.firstFalse)} |`,
    `| Not statements the second reads as one, asked of every row | ${shown(summary.secondFalse)} |`,
    `| Not statements that would stop (both readings) | ${shown(summary.falseStops)} |`,
    "",
    `On what is not a statement: both ${String(summary.table.both)}, the first only ${String(summary.table.firstOnly)}, the second only ${String(summary.table.secondOnly)}, neither ${String(summary.table.neither)}; φ ${summary.phi === undefined ? "undefined" : summary.phi.toFixed(2)}. ${String(summary.failed)} rows failed and count in no rate.`,
    "",
    `Verdict: ${verdicts[summary.verdict]}.`,
  ].join("\n");
}
