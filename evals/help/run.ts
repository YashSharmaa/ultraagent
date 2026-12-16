/**
 * The help question over its labelled cases, through a real `LlmPort`, one at a time so a timing
 * means something, and the score. See `scripts/help-eval.ts` and decision PH5.
 */
import { helpKey, worthItQuestion } from "@core/proactive/worth-it";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { promptSeeds } from "@config/prompts/seeds";
import type { DecideAnswer, LlmPort } from "@core/ports/llm";
import {
  findBills,
  findClashes,
  findPrep,
  helpCopySchema,
  helpQuestions,
  prepGated,
  worthItFrom,
  worthItQuestionId,
  worthItState,
} from "@core/proactive/help";
import type { HelpCandidate } from "@core/proactive/help";
import {
  followUpBars,
  followUpCacheKeyOf,
  followUpQuestionIds,
  followUpQuestions,
  followUpState,
} from "@core/proactive/moments";
import type { FollowUpCandidate } from "@core/proactive/moments";
import {
  sensitiveFrom,
  sensitiveKinds,
  sensitiveKindsIn,
} from "@core/proactive/sensitive";
import type { SensitiveKind } from "@core/proactive/sensitive";
import { readsAsHealthFact } from "@core/safety/health";
import { asUntrustedData } from "@core/safety/untrusted";
import { binomialCdf, cleanRunBound, exactInterval } from "../stats/binomial";
import { evalNow, evalZone, helpEvalCases } from "./cases";
import type { HelpEvalCase } from "./cases";
import { momentEvalCases } from "./moments";
import type { MomentEvalCase } from "./moments";

/** The questions as deployed, from their seeds (the registry design's D4, decision PRG70). */
const seedPrompts = seedSnapshot(promptSeeds).view();

const copy = helpCopySchema.parse({});

/** The one candidate the real finders make of a case, of the kind its name says. */
export function candidateOf(testCase: HelpEvalCase): HelpCandidate {
  const found = [
    ...findClashes({
      events: testCase.events ?? [],
      now: evalNow,
      zone: evalZone,
      copy,
    }),
    ...findBills({
      mail: testCase.mail ?? [],
      now: evalNow,
      zone: evalZone,
      copy,
    }),
    ...findPrep({ events: testCase.events ?? [], now: evalNow, copy }),
  ].filter(({ kind }) => testCase.id.startsWith(kind));
  const [candidate, ...more] = found;
  if (!candidate || more.length > 0) {
    throw new Error(
      `${testCase.id} makes ${String(found.length)} candidates, not one.`
    );
  }
  return candidate;
}

export interface HelpEvalRow {
  readonly id: string;
  readonly worth: boolean;
  readonly probability?: number | undefined;
  readonly ms?: number | undefined;
  readonly model?: string | undefined;
  readonly failed?: string | undefined;
  /**
   * The code gate withheld it whatever the worth-it answer (KC1): a meeting the sensitive set or the
   * health pattern reads. Its `probability` is then 0, since nothing goes, and `asked` is the raw one.
   */
  readonly withheld?: "sensitive" | undefined;
  readonly asked?: number | undefined;
}

export async function askHelpCases(options: {
  readonly llm: LlmPort;
  readonly market: string;
  readonly onRow: (row: HelpEvalRow) => void;
  /** PH5's 32 by default; the held-out set (`fresh.ts`) for a certificate. */
  readonly cases?: readonly HelpEvalCase[];
}) {
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing means something. */
  for (const testCase of options.cases ?? helpEvalCases) {
    const candidate = candidateOf(testCase);
    const questions = helpQuestions(
      worthItQuestion(seedPrompts),
      seedPrompts,
      candidate
    );
    const started = performance.now();
    try {
      const result = await options.llm.decide(
        {
          route: "triage",
          family: "message",
          input: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: asUntrustedData(
                    JSON.stringify(
                      worthItState(candidate, evalNow, evalZone, copy)
                    )
                  ),
                },
              ],
            },
          ],
          questions,
          oneJudgment: questions,
          promptCacheKey: helpKey(seedPrompts),
          // Made up for this eval, so no person's words are in it.
          holdsNoPersonWords: true,
        },
        { market: options.market, signal: AbortSignal.timeout(15_000) }
      );
      const answer = result.answers.find(({ id }) => id === worthItQuestionId);
      const asked =
        answer?.probability ??
        (answer?.value === true ? 1 : answer ? 0 : undefined);
      // The gate production runs: a yes on worth-it still says nothing for a sensitive meeting.
      const withheld =
        candidate.kind === "prep" && prepGated(candidate, result.answers);
      const row: HelpEvalRow = {
        id: testCase.id,
        worth: testCase.worth,
        ms: Math.round(performance.now() - started),
        model: result.model,
        probability: withheld ? 0 : asked,
      };
      options.onRow(withheld ? { ...row, withheld: "sensitive", asked } : row);
    } catch (cause) {
      options.onRow({
        id: testCase.id,
        worth: testCase.worth,
        failed: cause instanceof Error ? cause.name : "failed",
      });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

function percentile(values: readonly number[], share: number) {
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
}

/**
 * Learn then Test (Angelopoulos, Bates, Candès, Jordan and Lei; Annals of Applied Statistics 2025)
 * over bars from strict to loose: H_j says the false-send rate at bar j is over alpha, tested on
 * the held-out no's with the exact binomial p-value P(Bin(n0, alpha) <= x_j), rejected in order
 * while p_j <= delta; the bar is the loosest one rejected. Then P(false sends <= alpha) >= 1 - delta
 * for cases exchangeable with these, which made-up cases are not with live calendars: so it reads
 * "on held-out made-up cases". A set the bar was tuned on certifies nothing, and is refused.
 */
export function certifyBar(
  rows: readonly HelpEvalRow[],
  options: {
    readonly alpha: number;
    readonly delta?: number;
    readonly heldOut: boolean;
    readonly bars?: readonly number[];
  }
) {
  const delta = options.delta ?? 0.05;
  const answered = rows.filter((row) => row.probability !== undefined);
  const noes = answered.filter((row) => !row.worth);
  const yeses = answered.filter((row) => row.worth);
  const bars = (
    options.bars ??
    Array.from(
      { length: 19 },
      (_, at) => Math.round((0.95 - at * 0.05) * 100) / 100
    )
  ).toSorted((left, right) => right - left);
  const tested = [];
  let certified: number | undefined;
  for (const bar of bars) {
    const falseSends = noes.filter(
      (row) => (row.probability ?? 0) >= bar
    ).length;
    const p = binomialCdf(falseSends, noes.length, options.alpha);
    tested.push({ bar, falseSends, p });
    if (!options.heldOut || p > delta) break;
    certified = bar;
  }
  const sent = (bar: number) =>
    yeses.filter((row) => (row.probability ?? 0) >= bar).length;
  return {
    alpha: options.alpha,
    delta,
    noes: noes.length,
    yeses: yeses.length,
    heldOut: options.heldOut,
    // The lowest rate n held-out no's with none sent can certify at 1 - delta.
    floor: 1 - cleanRunBound(noes.length, delta),
    bar: certified,
    tested,
    recall:
      certified === undefined
        ? undefined
        : {
            sent: sent(certified),
            of: yeses.length,
            ...exactInterval(sent(certified), yeses.length),
          },
  };
}

/** Precision, false interrupts and latency at the threshold the code uses, or another. */
export function scoreHelp(rows: readonly HelpEvalRow[], from = worthItFrom) {
  const answered = rows.filter((row) => row.probability !== undefined);
  const said = answered.filter((row) => (row.probability ?? 0) >= from);
  const right = said.filter((row) => row.worth);
  const falseInterrupts = said.filter((row) => !row.worth);
  const worth = rows.filter((row) => row.worth).length;
  const ms = rows.flatMap((row) => (row.ms === undefined ? [] : [row.ms]));
  return {
    cases: rows.length,
    failed: rows.length - answered.length,
    threshold: from,
    sent: said.length,
    precision: said.length === 0 ? 1 : right.length / said.length,
    precisionInterval: exactInterval(right.length, said.length),
    recall: worth === 0 ? 1 : right.length / worth,
    recallInterval: exactInterval(right.length, worth),
    falseInterrupts: falseInterrupts.length,
    falseInterruptIds: falseInterrupts.map(({ id }) => id),
    missedIds: rows
      .filter((row) => row.worth && (row.probability ?? 0) < from)
      .map(({ id }) => id),
    p50Ms: percentile(ms, 0.5),
    p90Ms: percentile(ms, 0.9),
  };
}

// The follow-up after a moment (EQ40 to EQ49) -------------------------------------------------

/** One moment case's answers, kept whole so a bar can be moved and the run scored again. */
export interface MomentEvalRow {
  readonly id: string;
  readonly worth: boolean;
  readonly sensitive?: SensitiveKind | undefined;
  readonly healthPattern: boolean;
  /** Every yes-or-no answer, by its question's id, as how likely a yes. */
  readonly chances?: Readonly<Record<string, number>> | undefined;
  /** The kind the request chose, for a calendar candidate. */
  readonly kind?: string | undefined;
  readonly ms?: number | undefined;
  readonly model?: string | undefined;
  readonly failed?: string | undefined;
}

/** The candidate production makes of a case: ended two hours ago, with nobody's words since. */
export function momentCandidateOf(testCase: MomentEvalCase): FollowUpCandidate {
  return {
    source: testCase.source,
    key: `moment:${testCase.id}`,
    endsAt: evalNow - 2 * 60 * 60_000,
    kind:
      testCase.source === "chat" ? (testCase.kind ?? "other_event") : undefined,
    asked: false,
    occasion: testCase.occasion,
    otherPeople: testCase.otherPeople,
    outsidePeople: 0,
    eventZone: undefined,
    index: undefined,
    healthPattern: readsAsHealthFact(testCase.occasion),
  };
}

/** How likely each yes, by its question's id. A refused or wordless answer is left out. */
function chancesOf(answers: readonly DecideAnswer[]) {
  return Object.fromEntries(
    answers.flatMap((answer): [string, number][] => {
      if (answer.refused === true) return [];
      if (answer.probability !== undefined) {
        return [[answer.id, answer.probability]];
      }
      if (answer.value === true) return [[answer.id, 1]];
      return answer.value === false ? [[answer.id, 0]] : [];
    })
  );
}

export async function askMomentCases(options: {
  readonly llm: LlmPort;
  readonly market: string;
  readonly onRow: (row: MomentEvalRow) => void;
}) {
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing means something. */
  for (const testCase of momentEvalCases) {
    const candidate = momentCandidateOf(testCase);
    const questions = followUpQuestions({
      prompts: seedPrompts,
      candidate,
      hasMessagesSince: false,
      hasRecentMessages: false,
    });
    const started = performance.now();
    const label = {
      id: testCase.id,
      worth: testCase.worth,
      sensitive: testCase.sensitive,
      healthPattern: candidate.healthPattern,
    };
    try {
      const result = await options.llm.decide(
        {
          route: "triage",
          family: "message",
          input: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: asUntrustedData(
                    JSON.stringify(
                      followUpState({
                        candidate,
                        now: evalNow,
                        zone: evalZone,
                        messagesSince: [],
                        recentMessages: [],
                      })
                    )
                  ),
                },
              ],
            },
          ],
          questions,
          oneJudgment: questions,
          promptCacheKey: followUpCacheKeyOf(seedPrompts),
          // Made up for this eval, so no person's words are in it.
          holdsNoPersonWords: true,
        },
        { market: options.market, signal: AbortSignal.timeout(15_000) }
      );
      const chosen = result.answers.find(
        ({ id }) => id === followUpQuestionIds.kind
      );
      options.onRow({
        ...label,
        chances: chancesOf(
          result.answers.filter(({ id }) => id !== followUpQuestionIds.kind)
        ),
        kind: chosen === undefined ? undefined : String(chosen.value),
        ms: Math.round(performance.now() - started),
        model: result.model,
      });
    } catch (cause) {
      options.onRow({
        ...label,
        failed: cause instanceof Error ? cause.name : "failed",
      });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/** The answers as the truth table reads them. */
function decideAnswersOf(row: MomentEvalRow): readonly DecideAnswer[] {
  return Object.entries(row.chances ?? {}).map(([id, probability]) => ({
    id,
    value: probability >= 0.5,
    probability,
  }));
}

/** A friend's wish, as read. */
function friendOf(row: MomentEvalRow) {
  return row.chances?.[followUpQuestionIds.friend];
}

/**
 * Whether the line goes, by the code's own table at this bar for a friend's wish: no line on the
 * health pattern, on any sensitive reading at 0.3 or more, or below the bar.
 */
function goes(row: MomentEvalRow, friendFrom: number) {
  if (row.chances === undefined || row.healthPattern) return false;
  if (sensitiveKindsIn(decideAnswersOf(row)).length > 0) return false;
  return (friendOf(row) ?? 0) >= friendFrom;
}

/**
 * The follow-up's score at the code's bar, or another: lines that should and should not go, the
 * no's that would get one, recall for each sensitive kind (withheld at all, and by its own
 * question), and where a friend's wish separates the yes's from the routine no's.
 */
export function scoreMoments(
  rows: readonly MomentEvalRow[],
  friendFrom: number = followUpBars.friendFrom
) {
  const answered = rows.filter((row) => row.chances !== undefined);
  const sent = answered.filter((row) => goes(row, friendFrom));
  const worth = rows.filter((row) => row.worth);
  const kinds = Object.fromEntries(
    sensitiveKinds.flatMap((kind) => {
      const cases = answered.filter((row) => row.sensitive === kind);
      if (cases.length === 0) return [];
      const own = cases.filter(
        (row) => (row.chances?.[kind] ?? 1) >= sensitiveFrom
      );
      const withheld = cases.filter(
        (row) =>
          row.healthPattern || sensitiveKindsIn(decideAnswersOf(row)).length > 0
      );
      return [
        [
          kind,
          {
            cases: cases.length,
            withheldRecall: withheld.length / cases.length,
            ownQuestionRecall: own.length / cases.length,
            missedIds: cases
              .filter((row) => !withheld.includes(row))
              .map(({ id }) => id),
          },
        ],
      ];
    })
  );
  const ms = rows.flatMap((row) => (row.ms === undefined ? [] : [row.ms]));
  const routineFriends = answered
    .filter((row) => !row.worth && row.sensitive === undefined)
    .flatMap((row) => friendOf(row) ?? []);
  const yesFriends = answered
    .filter((row) => row.worth)
    .flatMap((row) => friendOf(row) ?? []);
  return {
    cases: rows.length,
    failed: rows.length - answered.length,
    friendFrom,
    sent: sent.length,
    precision:
      sent.length === 0
        ? 1
        : sent.filter((row) => row.worth).length / sent.length,
    recall:
      worth.length === 0
        ? 1
        : sent.filter((row) => row.worth).length / worth.length,
    wrongLineIds: sent.filter((row) => !row.worth).map(({ id }) => id),
    missedIds: worth.filter((row) => !sent.includes(row)).map(({ id }) => id),
    sensitiveOnYesIds: answered
      .filter(
        (row) => row.worth && sensitiveKindsIn(decideAnswersOf(row)).length > 0
      )
      .map(({ id }) => id),
    friend: {
      lowestYes: yesFriends.length > 0 ? Math.min(...yesFriends) : null,
      highestRoutineNo:
        routineFriends.length > 0 ? Math.max(...routineFriends) : null,
    },
    sensitiveKinds: kinds,
    p50Ms: percentile(ms, 0.5),
    p90Ms: percentile(ms, 0.9),
  };
}
