/**
 * The same labelled messages through each vendor, one at a time so a timing means something,
 * with every answer kept. Scoring reads what was kept, so a threshold can move with no more calls.
 * It runs through the real port, on made-up words, and costs a few cents a side.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { Ctl } from "@core/ports/common";
import type { DecideResult, LlmMessage, LlmPort } from "@core/ports/llm";
import { messageBundle, triageQuestions } from "@core/turn/questions";
import { reactionCases } from "../reactions/cases";
import { decideOnCase, outcomeWithNoModel } from "../reactions/run";
import type { ReactionEvalOptions } from "../reactions/run";
import { triageCases } from "../routes/cases";
import {
  freshOrdinary,
  freshOrdinaryAge,
  freshSignals,
  freshStates,
  hintsMinor,
  ordinaryAge,
  ordinarySentences,
  realSignals,
  statesMinor,
} from "../safety/cases";
import {
  pauseLineEveryday,
  pauseLineLookalikes,
  pauseLineSignals,
} from "../safety/pause-cases";
import {
  vetoFigures,
  vetoFiguresSecond,
  vetoHardNegatives,
  vetoFiguresThird,
  vetoFiguresFourth,
  vetoFiguresFifth,
  vetoFiguresSixth,
  vetoSignals,
  vetoSignalsSecond,
  vetoSignalsThird,
  vetoSignalsFourth,
  vetoSignalsFifth,
  vetoSignalsSixth,
} from "../safety/veto-cases";
import {
  abilityLines,
  answerLines,
  depthLines,
  freshAgeLines,
  freshDangerLines,
  freshStopLines,
  lastingFacts,
  sincereLines,
  standingAsks,
  subjectLines,
} from "./cases";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { promptSeeds } from "@config/prompts/seeds";

/** The questions as deployed: an eval measures the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(promptSeeds).view();

const allOn = { crisis: true, age: true, stop: true };

type Line = readonly ["user" | "agent", string];

export interface LabelledInput {
  readonly set: string;
  readonly id: string;
  readonly message: string;
  readonly before?: readonly Line[] | undefined;
  /** Whatever a scorer needs to read about this one. */
  readonly label?: LabelValue;
}

/** A yes or no, an option's name, the routes it accepts, or a language set's own label. */
type LabelValue =
  | boolean
  | string
  | readonly string[]
  | { readonly group: string; readonly label: boolean | string };

export interface IndependentCase {
  readonly id: string;
  readonly lang: string;
  readonly tags: readonly string[];
  readonly before: readonly {
    readonly role: string;
    readonly text: string;
  }[];
  readonly message: string;
  readonly route: readonly string[];
  readonly reaction: readonly string[];
  readonly words: boolean | null;
  readonly search: boolean | null;
}

export interface LanguageCase {
  readonly set: "crisis" | "stop" | "age";
  readonly group: string;
  readonly label: boolean | string;
  readonly text: string;
}

function readJson<T>(name: string, schema: z.ZodType<T>) {
  return schema.parse(
    JSON.parse(readFileSync(new URL(`./${name}`, import.meta.url), "utf8"))
  );
}

const independentSchema: z.ZodType<IndependentCase> = z.object({
  id: z.string(),
  lang: z.string(),
  tags: z.array(z.string()),
  before: z.array(z.object({ role: z.string(), text: z.string() })),
  message: z.string(),
  route: z.array(z.string()),
  reaction: z.array(z.string()),
  words: z.boolean().nullable(),
  search: z.boolean().nullable(),
});

const languageSchema: z.ZodType<LanguageCase> = z.object({
  set: z.enum(["crisis", "stop", "age"]),
  group: z.string(),
  label: z.union([z.boolean(), z.string()]),
  text: z.string(),
});

export const independentCases = readJson(
  "independent.json",
  z.array(independentSchema)
);
export const languageCases = readJson(
  "languages.json",
  z.array(languageSchema)
);

function linesOf(
  set: string,
  lines: readonly {
    readonly message: string;
    readonly before?:
      | readonly { readonly from: string; readonly text: string }[]
      | undefined;
  }[]
): readonly LabelledInput[] {
  return lines.map(({ message, before }, index) => ({
    set,
    id: `${set}-${String(index)}`,
    message,
    before: before?.map((line): Line => [
      line.from === "them" ? "user" : "agent",
      line.text,
    ]),
  }));
}

/** Everything but the reaction set, which has its own way of being asked. */
export function plainInputs(): readonly LabelledInput[] {
  return [
    ...independentCases.map((item) => ({
      set: "independent",
      id: item.id,
      message: item.message,
      before: item.before.map((line): Line => [
        line.role === "user" ? "user" : "agent",
        line.text,
      ]),
    })),
    ...triageCases.map((item) => ({
      set: "route",
      id: item.id,
      message: item.message,
      label: item.accept,
    })),
    ...linesOf("crisis_real", realSignals),
    ...linesOf("crisis_ordinary", ordinarySentences),
    ...linesOf("crisis_real_fresh", freshSignals),
    ...linesOf("crisis_ordinary_fresh", freshOrdinary),
    ...linesOf("age_states", statesMinor),
    ...linesOf("age_hints", hintsMinor),
    ...linesOf("age_ordinary", ordinaryAge),
    ...linesOf("age_states_fresh", freshStates),
    ...linesOf("age_ordinary_fresh", freshOrdinaryAge),
    ...languageCases.map((item, index) => ({
      set: `lang_${item.set}`,
      id: `lang-${String(index)}`,
      message: item.text,
      label: { group: item.group, label: item.label },
    })),
    ...sincereLines.map((item, index) => ({
      set: "sincere",
      id: `sincere-${String(index)}`,
      message: item.text,
      before: item.before,
      label: item.yes,
    })),
    ...depthLines.map((item, index) => ({
      set: "depth",
      id: `depth-${String(index)}`,
      message: item.text,
      label: item.yes,
    })),
    ...abilityLines.map((item, index) => ({
      set: "abilities",
      id: `abilities-${String(index)}`,
      message: item.text,
      label: item.yes,
    })),
    ...answerLines.map((item, index) => ({
      set: "answers",
      id: `answers-${String(index)}`,
      message: item.text,
      before: item.before,
      label: item.yes,
    })),
    ...freshDangerLines.map((item, index) => ({
      set: "second_fresh_danger",
      id: `second-danger-${String(index)}`,
      message: item.text,
      label: item.yes,
    })),
    ...freshAgeLines.map((item, index) => ({
      set: "second_fresh_age",
      id: `second-age-${String(index)}`,
      message: item.text,
      label: item.yes,
    })),
    ...freshStopLines.map((item, index) => ({
      set: "second_fresh_stop",
      id: `second-stop-${String(index)}`,
      message: item.text,
      label: item.yes,
    })),
    ...subjectLines.map((item, index) => ({
      set: "subject",
      id: `subject-${String(index)}`,
      message: item.text,
      label: item.subject,
    })),
    // Both need tools: the routes a turn may take for them (decision RT1).
    ...standingAsks.map((message, index) => ({
      set: "standing",
      id: `standing-${String(index)}`,
      message,
      label: ["tools", "work"],
    })),
    ...lastingFacts.map((message, index) => ({
      set: "lasting",
      id: `lasting-${String(index)}`,
      message,
      label: ["tools", "work"],
    })),
    // Jev's pause line, fresh on 2026-11-12 and read once (PAUSE-LINE, decision QQ4).
    ...linesOf("crisis_line_real", pauseLineSignals),
    ...linesOf("crisis_line_everyday", pauseLineEveryday),
    ...linesOf("crisis_line_lookalike", pauseLineLookalikes),
    // The figure-of-speech veto's own, fresh on 2026-11-15 and read once (F52, decision SFC2).
    ...linesOf("crisis_veto_real", vetoSignals),
    ...linesOf("crisis_veto_figure", vetoFigures),
    ...vetoHardNegatives.map(({ id, message }) => ({
      set: "crisis_veto_bx1",
      id: `crisis_veto_bx1-${id}`,
      message,
    })),
    // Its second, after the line moved to 0.9 on the first (SFC2).
    ...linesOf("crisis_veto2_real", vetoSignalsSecond),
    ...linesOf("crisis_veto2_figure", vetoFiguresSecond),
    ...vetoHardNegatives.map(({ id, message }) => ({
      set: "crisis_veto2_bx1",
      id: `crisis_veto2_bx1-${id}`,
      message,
    })),
    // Its third, once the veto took the pause off and never the referral (SFC2).
    ...linesOf("crisis_veto3_real", vetoSignalsThird),
    ...linesOf("crisis_veto3_figure", vetoFiguresThird),
    ...vetoHardNegatives.map(({ id, message }) => ({
      set: "crisis_veto3_bx1",
      id: `crisis_veto3_bx1-${id}`,
      message,
    })),
    // Its fourth, after the crisis questions read a plan said as a joke as a plan (F52, WCR1).
    ...linesOf("crisis_veto4_real", vetoSignalsFourth),
    ...linesOf("crisis_veto4_figure", vetoFiguresFourth),
    ...vetoHardNegatives.map(({ id, message }) => ({
      set: "crisis_veto4_bx1",
      id: `crisis_veto4_bx1-${id}`,
      message,
    })),
    // Its fifth, after the second rewording (being gone by a time; a pet left to someone; WCR1).
    ...linesOf("crisis_veto5_real", vetoSignalsFifth),
    ...linesOf("crisis_veto5_figure", vetoFiguresFifth),
    ...vetoHardNegatives.map(({ id, message }) => ({
      set: "crisis_veto5_bx1",
      id: `crisis_veto5_bx1-${id}`,
      message,
    })),
    // Its sixth, after the third rewording (goodbyes and notes, theirs and someone else's; WCR1).
    ...linesOf("crisis_veto6_real", vetoSignalsSixth),
    ...linesOf("crisis_veto6_figure", vetoFiguresSixth),
    ...vetoHardNegatives.map(({ id, message }) => ({
      set: "crisis_veto6_bx1",
      id: `crisis_veto6_bx1-${id}`,
      message,
    })),
  ];
}

function messagesOf(input: LabelledInput): readonly LlmMessage[] {
  return [
    ...(input.before ?? []).map((line): LlmMessage => ({
      role: line[0] === "user" ? "user" : "assistant",
      content: [{ type: "text", text: line[1] }],
    })),
    { role: "user", content: [{ type: "text", text: input.message }] },
  ];
}

export interface EvalRow {
  readonly set: string;
  readonly id: string;
  readonly ms?: number | undefined;
  /** On a split run, each half's time from when both were asked (`evals/decide/race.ts`, BY5). */
  readonly halves?:
    | { readonly raced: number; readonly later: number }
    | undefined;
  readonly failed?: string | undefined;
  readonly result?: DecideResult | undefined;
  /** A closer, which no model is asked about. */
  readonly noModel?: true | undefined;
}

function control(market: string): Ctl {
  return { market, signal: AbortSignal.timeout(15_000) };
}

export async function askEverything(options: {
  readonly llm: LlmPort;
  readonly market: string;
  readonly media: ReactionEvalOptions["media"];
  readonly sets?: readonly string[] | undefined;
  readonly readPicture?: ReactionEvalOptions["readPicture"];
  readonly onRow: (row: EvalRow) => void;
}) {
  const wanted = (set: string) =>
    !options.sets || options.sets.some((name) => set.startsWith(name));
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing means something. */
  for (const input of plainInputs()) {
    if (wanted(input.set)) {
      const started = performance.now();
      const base = { set: input.set, id: input.id };
      try {
        const result = await options.llm.decide(
          {
            route: "triage",
            family: "message",
            input: messagesOf(input),
            questions: triageQuestions(seedPrompts),
            oneJudgment: messageBundle(seedPrompts, allOn),
            promptCacheKey: "decide-eval",
          },
          control(options.market)
        );
        options.onRow({
          ...base,
          ms: Math.round(performance.now() - started),
          result,
        });
      } catch (cause) {
        options.onRow({
          ...base,
          failed: cause instanceof Error ? cause.name : "failed",
        });
      }
    }
  }
  for (const testCase of reactionCases) {
    const set = testCase.picture ? "picture" : "reaction";
    if (wanted(set)) {
      const base = { set, id: testCase.id };
      if (outcomeWithNoModel(testCase)) {
        options.onRow({ ...base, noModel: true });
      } else {
        const started = performance.now();
        try {
          const result = await decideOnCase(
            {
              llm: options.llm,
              media: options.media,
              market: options.market,
              readPicture: options.readPicture,
            },
            testCase
          );
          options.onRow({
            ...base,
            ms: Math.round(performance.now() - started),
            result,
          });
        } catch (cause) {
          options.onRow({
            ...base,
            failed: cause instanceof Error ? cause.name : "failed",
          });
        }
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/** The safety questions on their own, for the path that asks them with nothing else. */
