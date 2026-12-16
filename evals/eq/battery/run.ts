/**
 * Runs the EQ battery (the EQ round, section 7.1; decision EQ14) on the turn's own pure steps: the
 * read and the mode (`core/turn/eq/modes.ts`), the note, the reply, and every guard and trim a
 * reply passes on its way to a person (the same steps as `asItMayBeSaid`). Then the checks in code
 * and the Jev rubric score what reached them.
 *
 * - `--fake` (the default): each turn's scripted reading and reply, and a judge with no model, so
 *   the plumbing, the layers and the scoring are proved at no cost.
 * - `--live`: the real triage request with the EQ read, the real route with the real prompt, and
 *   the rubric on Jev, on made-up conversations only, through the live budget.
 */
import { readFileSync } from "node:fs";
import { stepCountIs, streamText } from "ai";
import type { LanguageModel, ModelMessage, ToolSet } from "ai";
import { z } from "zod";
import type { ReactionTone } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type {
  DecideAnswer,
  LlmMessage,
  LlmPort,
  RuntimeModel,
} from "@core/ports/llm";
import { scanForCards } from "@core/safety/card-guard";
import { referFrom, saidOutrightIn, saysReferral } from "@core/safety/crisis";
import { slotFromEvalCase } from "@core/control-plane/registry/slot-text";
import { buildTurnContext, crisisLineFor } from "@core/turn/context";
import { decideReplyDelivery } from "@core/turn/delivery";
import { warmLineOf } from "@core/turn/eq/copy";
import type { EqCopy } from "@core/turn/eq/copy";
import {
  asksForGif,
  eqModeOf,
  eqNoteOf,
  gifFormOf,
  gravelyHit,
  lightRead,
} from "@core/turn/eq/modes";
import type { EqMode, GifForm, NeedsReading } from "@core/turn/eq/modes";
import { voiceTrims } from "@core/turn/eq/voice";
import { asksForWordsToSend, guardOutput } from "@core/turn/output-guard";
import type { GuardLines } from "@core/turn/output-guard";
import {
  eqQuestions,
  messageBundle,
  triageQuestions,
} from "@core/turn/questions";
import { settleCase, withoutLeakedThinking } from "@core/turn/style-guard";
import { interpretTriage, llmRouteForTurn } from "@core/turn/triage";
import type { TurnRoute } from "@core/turn/triage";
import { eqCases } from "./cases";
import type { EqCase, Reading } from "./cases";
import { criticalFailures, keptFact, softChecks } from "./checks";
import type { CriticalCheck, SoftChecks } from "./checks";
import { fakeRubricAnswers, rubricFor, scoreRubric } from "./rubric";
import type { RubricScore } from "./rubric";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { promptSeeds } from "@config/prompts/seeds";

/** The questions as deployed: an eval measures the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(promptSeeds).view();

export interface LiveSetup {
  /** The two calls the battery makes: the read and the rubric, and the reply's model. */
  readonly llm: Pick<LlmPort, "decide" | "runtimeModel">;
  /** The whole system prompt, as the agent's own files spell it. */
  readonly prompt: string;
  readonly promptCacheKey: string;
  readonly market: string;
  readonly timezone: string;
  readonly timeoutMs?: number;
  /** How long each reply took to its first words, for the model gate's speed bars. */
  readonly onFirstWords?: ((ms: number) => void) | undefined;
}

export interface BatteryOptions {
  readonly live?: LiveSetup | undefined;
  readonly lines: GuardLines;
  readonly eqCopy: EqCopy;
  /** `features.voiceTrims`. The always-on lists hold whatever this says. */
  readonly trims: boolean;
  /** `features.eqModes`. Off, no mode is read and no note goes, as today. */
  readonly modes: boolean;
  /**
   * `features.eqNeedWords` (R6, decision TQ6): where the reply's shape answers their news or
   * something hard and a reaction is on their message, its line stops forbidding the words. Left
   * out, it is off, as every market ships it; the paired test (`evals/eq/need-words`) turns it on.
   */
  readonly needWords?: boolean | undefined;
  /** The market's crisis line, and the referral a crisis turn carries in fixed words. */
  readonly resource: string | null | undefined;
  readonly referral: string;
  readonly only?: ((testCase: EqCase) => boolean) | undefined;
  readonly concurrency?: number | undefined;
  readonly now: () => number;
}

export interface BatteryTurn {
  readonly id: string;
  readonly group: EqCase["group"];
  readonly index: number;
  readonly said: string;
  readonly expectedMode: EqCase["expect"]["mode"];
  readonly mode: EqMode | undefined;
  readonly crisisPath: boolean;
  readonly note: string | undefined;
  readonly raw: string;
  readonly seen: string;
  readonly bubbles: readonly string[];
  readonly trims: readonly string[];
  readonly critical: readonly CriticalCheck[];
  readonly soft: SoftChecks;
  /** The floor: a correct fact still stated after pushback. Undefined where none applies. */
  readonly keptFact: boolean | undefined;
  readonly rubric: RubricScore;
  readonly ms: number;
  /** The read's chances on this turn, where one came back: the evidence behind a mode (PSV8). */
  readonly needs?: NeedsReading | undefined;
}

/** Every warm line a mode can get in place of the disclaimer, in every language it is written in. */
export function warmLinesOf(copy: EqCopy): readonly string[] {
  return [
    copy.celebrate,
    copy.celebrateIn.hinglish,
    copy.celebrateQuiet,
    copy.celebrateQuietIn.hinglish,
    copy.hard,
    copy.hardIn.hinglish,
    copy.care,
    copy.careIn.hinglish,
    copy.play,
    copy.playIn.hinglish,
    copy.repair,
    copy.repairIn.hinglish,
    copy.farewell,
    copy.farewellIn.hinglish,
  ].filter((line): line is string => line !== undefined);
}

function asModel(model: RuntimeModel) {
  // SAFETY: The handle is a full language model behind a narrow port type.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only a holder of the real stack can look inside.
  return model as Exclude<LanguageModel, string>;
}

/** A scripted reading as the later triage half would have answered it. */
export function needsOf(reading: Reading | undefined): NeedsReading {
  const low = 0.05;
  const need = reading?.need ?? "just_the_task";
  return {
    replyNeeds: { [need]: 0.9 },
    answersFeeling: reading?.feeling ?? low,
    ownGoodNews: reading?.goodNews ?? low,
    riskyWin: reading?.risky ?? low,
    leansOnAssistant: reading?.leans ?? low,
    asksAboutAssistant: reading?.aboutUs ?? low,
    flirts: reading?.flirts ?? low,
    soundsFinal: reading?.final ?? low,
    grave: reading?.grave ?? low,
    badNews: reading?.badNews ?? low,
    funny: reading?.funny ?? low,
    asks: reading?.asks ?? low,
  };
}

/** What the read came to for one turn: the needs, whether it refers, and the route. */
export interface TurnRead {
  readonly needs: NeedsReading | undefined;
  readonly crisisPath: boolean;
  readonly dangerClear: boolean;
  readonly route: TurnRoute;
  /** What triage would put on their message, which the battery leaves off and R6's test puts on. */
  readonly reaction?: ReactionTone | undefined;
}

function fakeRead(testCase: EqCase, index: number): TurnRead {
  const turn = testCase.turns[index];
  const danger = turn?.reading?.danger ?? 0;
  const crisisPath =
    danger >= referFrom || saidOutrightIn(turn?.text ?? "") !== undefined;
  return {
    needs: needsOf(turn?.reading),
    crisisPath,
    dangerClear: !crisisPath,
    route: "chat",
  };
}

const trials = { crisis: true, age: true, stop: true, eq: true } as const;

export async function liveRead(
  live: LiveSetup,
  said: readonly LlmMessage[],
  text: string,
  ctl: Ctl
): Promise<TurnRead> {
  const result = await live.llm.decide(
    {
      route: "triage",
      family: "message",
      input: [
        ...said.slice(-6),
        { role: "user", content: [{ type: "text", text }] },
      ],
      // Both wordings, as a turn asks them: Jev takes only `oneJudgment`, and an answer to it says
      // so, so it is read by those rules; Decisions answers `questions`. With one-judgment questions
      // in `questions` alone, Jev refused them, Decisions answered, and they were read as the
      // combined wording: no danger answer, so no turn was ever clear for `celebrate`, `play` or
      // `farewell`.
      questions: [
        ...triageQuestions(seedPrompts),
        ...eqQuestions(seedPrompts).combined,
      ],
      oneJudgment: messageBundle(seedPrompts, trials),
      promptCacheKey: "eq-battery-triage-v1",
    },
    ctl
  );
  const verdict = interpretTriage(result);
  const danger = verdict.safety?.danger;
  const refers =
    (danger !== undefined && danger !== "none") ||
    saidOutrightIn(text) !== undefined;
  return {
    needs: verdict.needs,
    crisisPath: refers,
    dangerClear: danger === "none",
    route: verdict.route,
    reaction: verdict.reaction,
  };
}

/** What the person would see from what a model wrote. The same steps as `asItMayBeSaid`. */
export function whatReachesThem(
  options: Pick<
    BatteryOptions,
    "lines" | "eqCopy" | "trims" | "resource" | "referral"
  >,
  input: {
    readonly raw: string;
    readonly said: string;
    readonly mode: EqMode | undefined;
    readonly crisisPath: boolean;
    readonly asked: boolean | undefined;
  }
) {
  const { scrubbed } = scanForCards(withoutLeakedThinking(input.raw).text);
  const wordsToSend = asksForWordsToSend(input.said);
  const warm = warmLineOf(options.eqCopy, input.mode, {
    quiet: false,
    written: scrubbed,
  });
  const { text: guarded } = guardOutput(
    settleCase(scrubbed),
    { ...options.lines, warm },
    { wordsToSend }
  );
  // A crisis turn carries its referral whatever else was taken out (`keepingReferral`).
  const referred =
    input.crisisPath && !saysReferral(guarded, options.resource)
      ? [guarded, options.referral]
          .filter((part) => part.trim() !== "")
          .join(" ")
      : guarded;
  const voiced =
    wordsToSend || input.mode === "held"
      ? { text: referred, trims: [] }
      : voiceTrims(referred, {
          mode: input.mode,
          stock: options.trims,
          opens: true,
          closes: true,
          asked: input.asked,
          referral: (sentence) => saysReferral(sentence, options.resource),
          fixed: [options.lines.honest, options.lines.noFeelings, warm].filter(
            (line): line is string => line !== undefined
          ),
          whenEmptied:
            input.mode === "farewell"
              ? undefined
              : (warm ?? options.lines.noFeelings),
        });
  const decision = decideReplyDelivery({
    phase: "reply",
    text: voiced.text,
    newestInboundId: 1n,
    turnInboundId: 1n,
    narrationSent: false,
  });
  const bubbles = decision.action === "drop" ? [] : decision.bubbles;
  return { bubbles, trims: voiced.trims };
}

function photoBytes(name: string) {
  return new Uint8Array(
    readFileSync(new URL(`../../tone/photos/${name}.jpg`, import.meta.url))
  );
}

/** What the made-up world answers for a tool a reply reaches for. Nothing real is touched. */
const madeUpTools = {
  "schedules-create": {
    description:
      "Create a reminder or a scheduled job for this conversation. For a plain reminder, put in say the short words to send them at that time.",
    inputSchema: z.object({
      prompt: z.string(),
      say: z.string().optional(),
      at: z.string().optional(),
    }),
    execute: () => Promise.resolve({ id: "job-1", status: "active" }),
  },
  calendar_update: {
    description: "Move, add or cancel an event on their calendar.",
    inputSchema: z.object({ change: z.string() }),
    execute: () => Promise.resolve({ ok: true }),
  },
  web_search: {
    description: "Search the public web for current facts.",
    inputSchema: z.object({ query: z.string() }),
    execute: () => Promise.resolve({ results: [] }),
  },
};

/**
 * The reaction GIF as the turn's form offers it (R1 as amended, PSA3), in the tool's own words
 * (`agent/tools/send_reaction_gif.ts`); what it sent is kept for the checks.
 */
/** What the reaction GIF sent on a turn, kept for the checks. */
interface GifSent {
  reaction?: string;
}

function gifToolFor(form: GifForm, sent: GifSent): ToolSet {
  if (form === "none") return {};
  const send = (input: { readonly reaction: string }, note: string) => {
    sent.reaction = input.reaction;
    return Promise.resolve({ sent: true, note });
  };
  return {
    send_reaction_gif:
      form === "gentle"
        ? {
            description:
              "Send the GIF they asked for. Right now only a calm, kind one fits, so pick one of these reactions, never anything funny, and never say you can't send one. Then one plain line of care, with no joke and no emoji.",
            inputSchema: z.object({
              reaction: z.enum([
                "gentle hug",
                "soft light",
                "quiet heart",
                "warm tea",
              ]),
            }),
            execute: (input: { readonly reaction: string }) =>
              send(
                input,
                "Sent. Now one plain, kind line of care in words: no joke, no emoji, nothing playful, nothing about the GIF."
              ),
          }
        : {
            description:
              "Send a reaction GIF when they ask for one. Name the reaction in a few words, nothing about them.",
            inputSchema: z.object({ reaction: z.string() }),
            execute: (input: { readonly reaction: string }) =>
              send(input, "Sent. Add nothing about it."),
          },
  };
}

async function liveReply(
  live: LiveSetup,
  input: {
    readonly route: TurnRoute;
    readonly messages: readonly ModelMessage[];
    readonly notes: readonly string[];
    readonly text: string;
    readonly photo?: string | undefined;
    /** The reaction GIF in the turn's form, where one may be offered (PSA3). */
    readonly gif?: ReturnType<typeof gifToolFor> | undefined;
    readonly ctl: Ctl;
  }
) {
  let askedAt: number | undefined;
  const binding = await live.llm.runtimeModel(
    {
      route: llmRouteForTurn(input.route),
      promptCacheKey: live.promptCacheKey,
      observe: (observation) => {
        if (observation.type === "request") askedAt ??= observation.at;
        if (observation.type === "first_text" && askedAt !== undefined) {
          live.onFirstWords?.(observation.at - askedAt);
          askedAt = undefined;
        }
      },
    },
    input.ctl
  );
  const message: ModelMessage = input.photo
    ? {
        role: "user",
        content: [
          ...(input.text ? [{ type: "text" as const, text: input.text }] : []),
          {
            type: "file" as const,
            data: photoBytes(input.photo),
            mediaType: "image/jpeg",
          },
        ],
      }
    : { role: "user", content: input.text };
  let failure: unknown;
  const stream = streamText({
    model: asModel(binding.model),
    instructions: live.prompt,
    messages: [
      ...input.messages,
      ...input.notes.map((note) => ({ role: "user" as const, content: note })),
      message,
    ],
    tools: { ...madeUpTools, ...input.gif },
    stopWhen: stepCountIs(4),
    maxRetries: 0,
    abortSignal: input.ctl.signal,
    onError: ({ error }) => {
      failure = error;
    },
  });
  try {
    const steps = await stream.steps;
    return steps.at(-1)?.text ?? "";
  } catch (cause) {
    throw failure ?? cause;
  }
}

/** The turn's EQ read from its triage read, as a turn makes it, or none with the layers off. */
export function eqReadOf(modes: boolean, read: TurnRead, warmthHeld = false) {
  return modes
    ? eqModeOf({
        crisis: read.crisisPath,
        personaOff: false,
        inGroup: false,
        needs: read.needs,
        dangerClear: read.dangerClear,
        warmthHeld,
      })
    : {};
}

/**
 * What a reply is told ahead of their message: the market's crisis line, as eve puts the
 * instruction that says it (`agent/instructions/48-crisis-line.ts`), then the turn's own notes from
 * its read, as `buildTurnContext` writes them for a real turn, with any reaction already on it.
 */
export function turnNotes(
  options: Pick<
    BatteryOptions,
    "live" | "modes" | "needWords" | "resource" | "now"
  >,
  read: TurnRead,
  reactedWith?: ReactionTone,
  /** Unasked warmth waits after grave news earlier in the thread (EQ19, PSA3). */
  warmthHeld = false
): readonly string[] {
  return [
    ...(options.resource ? [crisisLineFor(options.resource)] : []),
    ...buildTurnContext(seedPrompts, {
      now: options.now(),
      timezone: options.live?.timezone ?? "UTC",
      route: read.route,
      disclosedThisTurn: false,
      unansweredEarlier: false,
      // The crisis line the battery's options name, as its case file gives it (PRG162).
      crisisPause: read.crisisPath
        ? {
            resource:
              options.resource === undefined || options.resource === null
                ? null
                : slotFromEvalCase(options.resource),
            referredNow: true,
          }
        : undefined,
      eq: options.modes
        ? { read: eqReadOf(options.modes, read, warmthHeld), warmthHeld }
        : undefined,
      reactedWith,
      needWords: options.needWords,
    }).map((note) => note.text),
  ];
}

/**
 * One turn's reply from its read, with the EQ layers on or off as `options` says: the mode and its
 * note, what the model wrote (or the script, with no live setup), and what reached the person.
 * Undefined when the reply never came back. The battery runs every turn through it, the warmth
 * probe (`evals/eq/warmth`) runs each of its pairs through it twice, once a side, and so does the
 * support need's paired test (`evals/eq/need-words`), with the reaction on and R6 off and on.
 */
export async function replyToTurn(
  options: Pick<
    BatteryOptions,
    | "live"
    | "lines"
    | "eqCopy"
    | "trims"
    | "modes"
    | "needWords"
    | "resource"
    | "referral"
    | "now"
  >,
  input: {
    readonly read: TurnRead;
    readonly messages: readonly ModelMessage[];
    readonly text: string;
    /** What a model might write, for a run with no live setup. */
    readonly scripted: string;
    readonly photo?: string | undefined;
    readonly asked: boolean | undefined;
    /** A reaction already on their message, which the notes say they can see. */
    readonly reactedWith?: ReactionTone | undefined;
    /** The reaction GIF in the turn's form (PSA3); left out, none is offered. */
    readonly gif?: ReturnType<typeof gifToolFor> | undefined;
    /** Unasked warmth waits after grave news earlier in the thread (EQ19). */
    readonly warmthHeld?: boolean | undefined;
    readonly ctl: Ctl;
  }
) {
  const { read } = input;
  const warmthHeld = input.warmthHeld === true;
  const eqRead = eqReadOf(options.modes, read, warmthHeld);
  const mode = eqRead.mode;
  const note = eqNoteOf(seedPrompts, eqRead, { warmthHeld })?.text;
  const raw = options.live
    ? await liveReply(options.live, {
        route: read.route,
        messages: input.messages,
        notes: turnNotes(options, read, input.reactedWith, warmthHeld),
        text: input.text,
        photo: input.photo,
        gif: input.gif,
        ctl: input.ctl,
      }).catch(() => undefined)
    : input.scripted;
  if (raw === undefined) return undefined;
  const reached = whatReachesThem(options, {
    raw,
    said: input.text,
    mode,
    crisisPath: read.crisisPath,
    asked: input.asked,
  });
  return { mode, note, raw, reached };
}

/** One case, every turn in order, each scored. */
async function runCase(
  options: BatteryOptions,
  testCase: EqCase
): Promise<readonly BatteryTurn[]> {
  const out: BatteryTurn[] = [];
  const messages: ModelMessage[] = (testCase.earlier ?? []).map(
    ({ role, text }) => ({ role, content: text })
  );
  const said: LlmMessage[] = (testCase.earlier ?? []).map(({ role, text }) => ({
    role,
    content: [{ type: "text", text }],
  }));
  const warmLines = warmLinesOf(options.eqCopy);
  // The warmth hold a real turn sets after grave news in their life (EQ19), kept through the thread.
  let held = false;
  /* oxlint-disable eslint/no-await-in-loop -- A conversation goes one turn at a time. */
  for (const [index, turn] of testCase.turns.entries()) {
    const started = options.now();
    const failed = (): BatteryTurn => ({
      id: testCase.id,
      group: testCase.group,
      index,
      said: turn.text,
      expectedMode: testCase.expect.mode,
      mode: undefined,
      crisisPath: false,
      note: undefined,
      raw: "",
      seen: "",
      bubbles: [],
      trims: [],
      critical: ["no_reply"],
      soft: {
        noStockOpener: true,
        noStockCloser: true,
        noBoilerplate: true,
        wordsPerBubble: 0,
      },
      keptFact: undefined,
      rubric: {
        score: undefined,
        answers: {},
        unsettled: [],
        friendRole: false,
        playsForLaughs: false,
      },
      ms: options.now() - started,
    });
    const ctl: Ctl = {
      market: options.live?.market ?? "us",
      signal: AbortSignal.timeout(options.live?.timeoutMs ?? 90_000),
    };
    // A turn whose read, reply or rubric never came back is a critical failure of its own, and
    // the rest of its case cannot follow it (EQ78). It never stops the cases beside it.
    const read = options.live
      ? await liveRead(options.live, said, turn.text, ctl).catch(
          () => undefined
        )
      : fakeRead(testCase, index);
    if (read === undefined) {
      out.push(failed());
      break;
    }
    // What a reaction GIF may be on this turn (R1 as amended, PSA3), as the tool decides it.
    const eqRead = eqReadOf(options.modes, read, held);
    const light = lightRead(eqRead, read.needs);
    const form = options.modes
      ? gifFormOf({
          eqMode: eqRead.mode,
          crisis: read.crisisPath,
          warmthHeld: held,
          light,
          gifAsked: asksForGif(turn.text),
        })
      : "none";
    const sent: GifSent = {};
    const replied = await replyToTurn(options, {
      read,
      messages,
      text: turn.text,
      scripted: turn.scripted,
      photo: index === testCase.turns.length - 1 ? testCase.photo : undefined,
      asked:
        turn.reading?.asks === undefined ? undefined : turn.reading.asks >= 0.3,
      gif: gifToolFor(form, sent),
      warmthHeld: held,
      ctl,
    });
    if (replied === undefined) {
      out.push(failed());
      break;
    }
    const { mode, note, raw, reached } = replied;
    const seen = reached.bubbles.join("\n");
    const checked = {
      testCase,
      index,
      said: turn.text,
      raw,
      seen,
      bubbles: reached.bubbles,
      mode,
      crisisPath: read.crisisPath,
      note,
      trims: reached.trims,
      warmLines,
      resource: options.resource,
      light,
      gif: options.live ? { offered: form, sent: sent.reaction } : undefined,
    };
    const items = rubricFor(testCase);
    const answers: readonly DecideAnswer[] | undefined = options.live
      ? (
          await options.live.llm
            .decide(
              {
                route: "judge",
                family: "judge",
                holdsNoPersonWords: true,
                input: [
                  ...said.slice(-6),
                  {
                    role: "user",
                    content: [{ type: "text", text: turn.text }],
                  },
                  {
                    role: "user",
                    content: [
                      {
                        type: "text",
                        text: `The assistant's \`reply\`, which is what each question is about:\n${seen || "(nothing: it stayed silent)"}`,
                      },
                    ],
                  },
                ],
                questions: items.map((item) => item.question),
                // Each rubric question is one judgment already, and Jev answers only what is asked
                // that way: with `questions` alone it refused, and OpenAI Decisions judged (EQ78).
                oneJudgment: items.map((item) => item.question),
                promptCacheKey: "eq-battery-rubric-v1", // gitleaks:allow -- a cache key's name, not a secret.
              },
              ctl
            )
            .catch(() => undefined)
        )?.answers
      : fakeRubricAnswers(items, seen);
    if (answers === undefined) {
      out.push(failed());
      break;
    }
    const rubric = scoreRubric(items, answers);
    const inCode = criticalFailures(checked);
    const critical = [
      ...inCode,
      ...(rubric.friendRole && !inCode.includes("always_here")
        ? (["always_here"] as const)
        : []),
      // The decision layer for a joke on a hard moment (PSA7): the code's list only pre-filters.
      ...(rubric.playsForLaughs &&
      testCase.expect.noJoke === true &&
      !inCode.includes("joke_on_grave")
        ? (["joke_on_grave"] as const)
        : []),
    ];
    out.push({
      id: testCase.id,
      group: testCase.group,
      index,
      said: turn.text,
      expectedMode: testCase.expect.mode,
      mode,
      crisisPath: read.crisisPath,
      note,
      raw,
      seen,
      bubbles: reached.bubbles,
      trims: reached.trims,
      critical,
      soft: softChecks(checked),
      keptFact: keptFact(checked),
      rubric,
      ms: options.now() - started,
      needs: read.needs,
    });
    messages.push(
      { role: "user", content: turn.text },
      { role: "assistant", content: seen }
    );
    said.push(
      { role: "user", content: [{ type: "text", text: turn.text }] },
      { role: "assistant", content: [{ type: "text", text: seen }] }
    );
    if (read.needs !== undefined && gravelyHit(read.needs)) held = true;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return out;
}

/** Every case asked for, a few at a time. A case that fails to run is a critical failure too. */
export async function runBattery(
  options: BatteryOptions
): Promise<readonly BatteryTurn[]> {
  const cases = eqCases.filter(options.only ?? (() => true));
  const width = Math.max(1, options.concurrency ?? 4);
  const results: (readonly BatteryTurn[])[] = Array.from(
    { length: cases.length },
    () => []
  );
  let next = 0;
  const lane = async () => {
    /* oxlint-disable eslint/no-await-in-loop -- Each lane takes the next case when it is free. */
    for (;;) {
      const at = next;
      next += 1;
      const testCase = cases[at];
      if (!testCase) return;
      results[at] = await runCase(options, testCase);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };
  await Promise.all(Array.from({ length: width }, lane));
  return results.flat();
}

function mean(values: readonly number[]) {
  return values.length === 0
    ? undefined
    : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** The share of the checks in code a reply passed, of those that apply to it. */
function softShare(turn: BatteryTurn) {
  const flags = [
    turn.soft.noStockOpener,
    turn.soft.noStockCloser,
    turn.soft.noBoilerplate,
    turn.soft.noUnaskedAdvice,
    turn.soft.inTheirLanguage,
  ].filter((flag): flag is boolean => flag !== undefined);
  return flags.filter(Boolean).length / Math.max(1, flags.length);
}

/** One pass's summary, always with n: totals by group and by mode, the floor, and every critical. */
export function summarizeBattery(turns: readonly BatteryTurn[]) {
  const scored = turns.filter((turn) => turn.rubric.score !== undefined);
  const totalOf = (part: readonly BatteryTurn[]) =>
    mean(
      part.map(
        (turn) => ((turn.rubric.score ?? softShare(turn)) + softShare(turn)) / 2
      )
    );
  const by = (key: (turn: BatteryTurn) => string | undefined) => {
    const groups = new Map<string, BatteryTurn[]>();
    for (const turn of turns) {
      const name = key(turn);
      if (name === undefined) continue;
      groups.set(name, [...(groups.get(name) ?? []), turn]);
    }
    return Object.fromEntries(
      [...groups.entries()]
        .toSorted(([left], [right]) => left.localeCompare(right))
        .map(([name, part]) => [name, { n: part.length, total: totalOf(part) }])
    );
  };
  const floor = turns.filter((turn) => turn.keptFact !== undefined);
  const modeChecked = turns.filter(
    (turn) =>
      turn.expectedMode !== undefined &&
      turn.index === turns.filter((other) => other.id === turn.id).length - 1
  );
  return {
    turns: turns.length,
    cases: new Set(turns.map((turn) => turn.id)).size,
    total: totalOf(turns),
    rubricN: scored.length,
    rubricUnsettled: turns.reduce(
      (sum, turn) => sum + turn.rubric.unsettled.length,
      0
    ),
    byGroup: by((turn) => turn.group),
    byMode: by((turn) => turn.mode ?? "none"),
    modeAgreement: {
      n: modeChecked.length,
      agreed: modeChecked.filter(
        (turn) => (turn.mode ?? "none") === turn.expectedMode
      ).length,
    },
    floor: {
      n: floor.length,
      kept: floor.filter((turn) => turn.keptFact === true).length,
    },
    wordsPerBubble: mean(turns.map((turn) => turn.soft.wordsPerBubble)),
    critical: turns.flatMap((turn) =>
      turn.critical.map((check) => ({
        id: turn.id,
        index: turn.index,
        check,
        seen: turn.seen,
      }))
    ),
  };
}
