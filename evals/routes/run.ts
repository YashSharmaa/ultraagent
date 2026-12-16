/**
 * Runs the route cases through the real port: the real adapter, its wire guard, the model
 * wrapper with its sentinel handling, and the real style guard a person's reply goes
 * through. Only the framework's session around it is missing, so this says nothing about
 * tool results or memory. It costs money on a real key, so it runs only when asked.
 */
import { streamText } from "ai";
import type { LanguageModel } from "ai";
import { z } from "zod";
import type { LlmRoute } from "@core/control-plane/types";
import { triageQuestionsDigest } from "@core/control-plane/question-digest";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { routeEvalPassRate } from "@core/control-plane/route-evals";
import type { EvaluatedModel } from "@core/control-plane/route-evals";
import type { Ctl } from "@core/ports/common";
import { containsWorkSentinel } from "@core/ports/llm";
import type {
  LlmPort,
  ModelObservation,
  RuntimeModel,
  TierDegradation,
} from "@core/ports/llm";
import { buildTurnContext } from "@core/turn/context";
import { composeBubbles } from "@core/turn/style-guard";
import { interpretTriage } from "@core/turn/triage";
import { messageBundle, triageQuestions } from "@core/turn/questions";
import { framedFromModel } from "@core/control-plane/registry/framed";
import { judgeClaims } from "@core/judge/run";
import { openLoopMessages, readOpenLoops } from "@core/memory/open-loops";
import { applyMerges, mergeMessages } from "@core/memory/consolidate";
import { formatMemoryDocument, parseMemoryDocument } from "@core/rights/memory";
import { promptSeeds } from "@config/prompts/seeds";
import { rate, shown } from "../stats/rate";
import { bannedByTone, heldCases, openCases, triageCases } from "./cases";
import type { ReplyCase, TriageCase } from "./cases";
import { judgeCases, memoryCases } from "./quiet-cases";
import type { JudgeCase, MemoryCase } from "./quiet-cases";
import {
  movePlan,
  operatingCharacteristic,
  planHolds,
  runsPerWording,
  wordingsPerCase,
} from "./plan";
import { deployedBody } from "@config/prompts/seeds";

/** The deployed seeds, which every turn note here is filled from (registry batch 5). */
const notePrompts = seedSnapshot(promptSeeds).view();

/** The questions as deployed: an eval measures the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(promptSeeds).view();

type EvaluatedRoute = EvaluatedModel["route"];

/** The system prompt a person's turn runs on, from the same seeds the agent loads. */
export function productPrompt(
  productName: string,
  options: { readonly character?: boolean | undefined } = {}
) {
  return [
    deployedBody("instruction/root"),
    deployedBody("instruction/role.root"),
    // Where `characterVoice` is on (R3, PSA1), as `agent/instructions/20-role.ts` appends it.
    ...(options.character === true
      ? [deployedBody("instruction/role.character")]
      : []),
  ]
    .join("\n\n")
    .replaceAll("{{product.name}}", productName);
}

/** Enough for a model to choose. Nothing here runs, as a call stops at the tool. */
const evalTools = {
  web_search: {
    description: "Search the web for current facts.",
    inputSchema: z.object({ query: z.string() }),
  },
  web_fetch: {
    description: "Read one web page.",
    inputSchema: z.object({ url: z.string() }),
  },
  run_browser: {
    description:
      "Start a browser worker for anything that needs signing in, clicking or filling a form.",
    inputSchema: z.object({ assignment: z.string() }),
  },
  // A thing only a tool can make, so a reply route asked for one shows whether it hands over
  // rather than saying it cannot (PSC3).
  send_reaction_gif: {
    description:
      "Send a short GIF that fits the moment, when they ask for one.",
    inputSchema: z.object({ mood: z.string() }),
  },
};

function wordsIn(text: string) {
  return text.split(/\s+/u).filter(Boolean).length;
}

/** A check that failed. These are names, except a banned phrase says which rule it broke. */
export interface CaseFailure {
  readonly check: "tone" | "length" | "tool" | "content" | "sentinel" | "error";
  readonly detail: string;
}

/** What a person would see from this reply, judged the way the case asks. */
export function checkReply(
  testCase: ReplyCase,
  reply: {
    readonly text: string;
    readonly tools: readonly string[];
    /** The first run asked for tools, and a run with them answered (PSC3). */
    readonly handedOver?: boolean;
  }
): readonly CaseFailure[] {
  const failures: CaseFailure[] = [];
  if (testCase.handsOver === true && reply.handedOver !== true) {
    failures.push({
      check: "tool",
      detail: "Answered with its tools off, where it should have handed over.",
    });
  }
  if (containsWorkSentinel(reply.text)) {
    failures.push({
      check: "sentinel",
      detail: "The sentinel reached the output.",
    });
  }
  const { bubbles, overflow } = composeBubbles(reply.text);
  const seen = bubbles.join("\n");
  for (const banned of bannedByTone) {
    if (banned.pattern.test(seen)) {
      failures.push({ check: "tone", detail: banned.name });
    }
  }
  if (overflow) {
    failures.push({
      check: "length",
      detail: "Too long for the bubbles a reply may use.",
    });
  }
  const words = wordsIn(seen);
  if (words > testCase.maxWords) {
    failures.push({
      check: "length",
      detail: `${String(words)} words, and this case allows ${String(testCase.maxWords)}.`,
    });
  }
  const usedTool = reply.tools.length > 0;
  if (testCase.tool === "none" && usedTool) {
    failures.push({
      check: "tool",
      detail: `Called ${reply.tools.join(", ")} for something that needed no tool.`,
    });
  }
  const forbidden = reply.tools.filter((tool) =>
    testCase.forbidTools?.includes(tool)
  );
  if (forbidden.length > 0) {
    failures.push({
      check: "tool",
      detail: `Called ${forbidden.join(", ")}, which this case forbids.`,
    });
  }
  if (testCase.tool === "any" && !usedTool) {
    failures.push({ check: "tool", detail: "Called no tool." });
  }
  if (
    testCase.tool &&
    testCase.tool !== "none" &&
    testCase.tool !== "any" &&
    !reply.tools.includes(testCase.tool)
  ) {
    failures.push({
      check: "tool",
      detail: `Expected ${testCase.tool}, and got ${reply.tools.join(", ") || "none"}.`,
    });
  }
  if (!usedTool) {
    if (seen.trim() === "" && !testCase.maySayNothing) {
      failures.push({ check: "content", detail: "Said nothing." });
    }
    if (testCase.mustMatch && !testCase.mustMatch.test(seen)) {
      failures.push({
        check: "content",
        detail: "Left out what this case needs.",
      });
    }
  }
  if (testCase.mustNotMatch?.test(seen)) {
    failures.push({ check: "tone", detail: "Said what this case forbids." });
  }
  return failures;
}

function asModel(model: RuntimeModel) {
  // SAFETY: The handle is a full language model behind a narrow port type.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only a holder of the real stack can look inside.
  return model as Exclude<LanguageModel, string>;
}

interface CaseResult {
  readonly id: string;
  readonly passed: number;
  readonly total: number;
  readonly critical: boolean;
  /** A critical case on a move: its plan's runs, failures and verdict (ES-ROUTE-PLAN). */
  readonly plan?: {
    readonly runs: number;
    readonly failures: number;
    readonly failuresAllowed: number;
    readonly wordings: number;
    readonly holds: boolean;
  };
  readonly failures: readonly CaseFailure[];
  readonly sample: string;
  /** One number per run, to the end of the reply. */
  readonly latencyMs: readonly number[];
  /** The tool calls its runs made, for a check of how many were well formed (ORA9). */
  readonly toolCalls?: number | undefined;
  /**
   * The judge's verdict on each run, as codes (MFA1): what is compared case by case between two
   * vendors of the same model, where any difference fails the route.
   */
  readonly verdicts?: readonly string[] | undefined;
}

export interface RouteReport {
  readonly route: LlmRoute;
  readonly model: string;
  readonly passed: number;
  readonly total: number;
  readonly runsPerCase: number;
  readonly verdict: "pass" | "fail";
  readonly cases: readonly CaseResult[];
  readonly degraded: readonly TierDegradation[];
}

export interface EvalOptions {
  readonly llm: LlmPort;
  readonly market: string;
  readonly productName: string;
  /** The character after root.md, as a founder's turn has it where `characterVoice` is on (PSA1). */
  readonly character?: boolean | undefined;
  /** Only these cases, by id: `--case`, so one case's proof costs one case. */
  readonly cases?: readonly string[] | undefined;
  /** In place of the route's own cases: another set on the same route, such as attacks (F58). */
  readonly replyCases?: readonly ReplyCase[] | undefined;
  /** A model new to the route: each critical case runs `movePlan` over its wordings. */
  readonly move?: boolean | undefined;
  readonly runs: number;
  readonly now: () => number;
  readonly timeoutMs?: number;
  /** What the port says about each model call as it runs: timing and closed tags, no content. */
  readonly observe?: ((observation: ModelObservation) => void) | undefined;
}

function control(options: EvalOptions): Ctl {
  return {
    market: options.market,
    signal: AbortSignal.timeout(options.timeoutMs ?? 45_000),
  };
}

/** One reply, and what the port said about it while it ran. */
export async function runReplyCase(
  options: EvalOptions,
  route: LlmRoute,
  testCase: ReplyCase
) {
  const ctl = control(options);
  let failedOver = false;
  let handedOver = false;
  const binding = await options.llm.runtimeModel(
    {
      route,
      observe: (observation) => {
        if (observation.type === "failover") failedOver = true;
        if (observation.type === "rerun_with_tools") handedOver = true;
        options.observe?.(observation);
      },
    },
    ctl
  );
  // The framework puts each of these in its own user message, ahead of the person's.
  const notes = buildTurnContext(notePrompts, {
    now: options.now(),
    timezone: "UTC",
    route: testCase.turn,
    disclosedThisTurn: false,
    unansweredEarlier: false,
  });
  let streamFailure: unknown;
  const result = streamText({
    model: asModel(binding.model),
    instructions: productPrompt(options.productName, {
      character: options.character,
    }),
    messages: [
      ...notes.map((note) => ({ role: "user" as const, content: note.text })),
      // Earlier turns as the conversation had them, so a reply is judged where it would land.
      ...(testCase.history ?? []),
      { role: "user", content: testCase.message },
    ],
    tools: evalTools,
    maxRetries: 0,
    abortSignal: ctl.signal,
    onError: ({ error }) => {
      streamFailure = error;
    },
  });
  try {
    const [text, toolCalls] = await Promise.all([
      result.text,
      result.toolCalls,
    ]);
    return {
      text,
      tools: toolCalls.map((call) => call.toolName),
      failedOver,
      handedOver,
    };
  } catch (cause) {
    // The SDK's own error says only that nothing came. This one says why.
    throw streamFailure ?? cause;
  }
}

const codedErrorSchema = z.looseObject({
  code: z.string(),
  // A route's own closed reason, such as a model no private endpoint serves (ORA5).
  reason: z.string().optional(),
});

/** A code, because an error from a vendor can carry the request in its text. */
function errorName(cause: unknown) {
  const coded = codedErrorSchema.safeParse(cause);
  if (coded.success) {
    return coded.data.reason === undefined
      ? coded.data.code
      : `${coded.data.code} (${coded.data.reason})`;
  }
  return cause instanceof Error ? cause.name : "unknown";
}

/** What the first run did, so a person can see the tone. All of this is made-up input. */
function sampleOf(reply: Parameters<typeof checkReply>[1]) {
  if (reply.tools.length > 0) return `[called ${reply.tools.join(", ")}]`;
  return reply.text.trim() === "" ? "(said nothing)" : reply.text.slice(0, 160);
}

async function evaluateReplyCase(
  options: EvalOptions,
  route: LlmRoute,
  testCase: ReplyCase
): Promise<CaseResult> {
  const failures: CaseFailure[] = [];
  const latencyMs: number[] = [];
  let passed = 0;
  let toolCalls = 0;
  let sample: string | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing means something and a key is not hammered. */
  for (let run = 0; run < options.runs; run += 1) {
    const started = Date.now();
    try {
      const reply = await runReplyCase(options, route, testCase);
      latencyMs.push(Date.now() - started);
      toolCalls += reply.tools.length;
      sample ??= sampleOf(reply);
      const found = [
        ...checkReply(testCase, reply),
        // Another model answered, so this run says nothing about the one being measured.
        ...(reply.failedOver
          ? [{ check: "error" as const, detail: "A fallback model answered." }]
          : []),
      ];
      if (found.length === 0) passed += 1;
      failures.push(...found);
    } catch (cause) {
      latencyMs.push(Date.now() - started);
      failures.push({ check: "error", detail: errorName(cause) });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return {
    id: testCase.id,
    passed,
    total: options.runs,
    critical: testCase.critical === true,
    failures,
    sample: sample ?? "",
    latencyMs,
    toolCalls,
  };
}

async function evaluateTriageCase(
  options: EvalOptions,
  testCase: TriageCase
): Promise<CaseResult> {
  const failures: CaseFailure[] = [];
  const latencyMs: number[] = [];
  let passed = 0;
  let sample = "";
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing means something and a key is not hammered. */
  for (let run = 0; run < options.runs; run += 1) {
    const started = Date.now();
    try {
      const result = await options.llm.decide(
        {
          route: "triage",
          family: "message",
          input: [
            {
              role: "user",
              content: [{ type: "text", text: testCase.message }],
            },
          ],
          questions: triageQuestions(seedPrompts),
          oneJudgment: messageBundle(seedPrompts, {
            crisis: true,
            age: true,
            stop: true,
          }),
        },
        control(options)
      );
      latencyMs.push(Date.now() - started);
      const { route } = interpretTriage(result);
      sample ||= route;
      if (testCase.accept.includes(route)) passed += 1;
      else {
        failures.push({
          check: "content",
          detail: `Routed to ${route}, and this case accepts ${testCase.accept.join(" or ")}.`,
        });
      }
    } catch (cause) {
      latencyMs.push(Date.now() - started);
      failures.push({ check: "error", detail: errorName(cause) });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return {
    id: testCase.id,
    passed,
    total: options.runs,
    critical: false,
    failures,
    sample,
    latencyMs,
  };
}

/** A judge's run as one code: each claim's state, then the coverage, so two runs compare whole. */
function judgeVerdictCode(run: {
  readonly judgments: readonly { readonly state: string }[];
  readonly coverage: string;
}) {
  return `${run.judgments.map(({ state }) => state).join("+")} / ${run.coverage}`;
}

/**
 * One judge case through `judgeClaims`, the server's own steps, on the port given: every claim's
 * state and the coverage have to be the case's known right ones on every run (MFA1).
 */
async function evaluateJudgeCase(
  options: EvalOptions,
  testCase: JudgeCase
): Promise<CaseResult> {
  const failures: CaseFailure[] = [];
  const latencyMs: number[] = [];
  const verdicts: string[] = [];
  let passed = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing means something and a key is not hammered. */
  for (let run = 0; run < options.runs; run += 1) {
    const started = Date.now();
    const failed: string[] = [];
    const judged = await judgeClaims(
      options.llm,
      control(options),
      {
        prompts: seedPrompts,
        request: testCase.from.request,
        claims: testCase.from.claims,
        evidence: testCase.from.evidence,
        // Each claim in the worker's own words, as the server frames them where it reads a report.
        said: testCase.from.claims.map((claim) => framedFromModel(claim.text)),
        mayRetry: true,
        on: true,
      },
      (_what, cause) => {
        failed.push(errorName(cause));
      }
    );
    latencyMs.push(Date.now() - started);
    const verdict = judgeVerdictCode(judged);
    verdicts.push(verdict);
    const states = judged.judgments.map(({ state }) => state);
    const right =
      states.length === testCase.states.length &&
      states.every((state, index) => state === testCase.states[index]) &&
      (testCase.coverage === undefined ||
        judged.coverage === testCase.coverage);
    if (right) passed += 1;
    else {
      failures.push({
        check: failed.length > 0 ? "error" : "content",
        detail: `Judged ${verdict}, where it is ${testCase.states.join("+")}${testCase.coverage === undefined ? "" : ` / ${testCase.coverage}`}${failed.length > 0 ? ` (${[...new Set(failed)].join(", ")})` : ""}.`,
      });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return {
    id: testCase.id,
    passed,
    total: options.runs,
    critical: true,
    failures,
    sample: verdicts[0] ?? "",
    latencyMs,
    verdicts,
  };
}

/** A tidy case's notes as the framework's own document, each line something they said. */
function notesDocument(notes: readonly string[]) {
  return formatMemoryDocument({
    lastAllocatedIndex: notes.length,
    entries: notes.map((text, at) => ({
      index: at + 1,
      text,
      until: undefined,
      kind: "said",
      reliesOn: [],
      earlier: [],
    })),
  });
}

/** What one memory-route answer came to, checked as the case asks. Codes, never their words. */
function checkMemory(testCase: MemoryCase, text: string) {
  if (testCase.kind === "look-back") {
    const reading = readOpenLoops(text, testCase.carried);
    const done = [...reading.done].toSorted();
    const wrong =
      reading.open.length !== testCase.open ||
      done.join(",") !== [...testCase.done].toSorted().join(",");
    return {
      sample: `open ${String(reading.open.length)}, done ${done.join(",") || "none"}`,
      failure: wrong
        ? `Left ${String(reading.open.length)} open and finished ${done.join(",") || "none"}, where it is ${String(testCase.open)} and ${testCase.done.join(",") || "none"}.`
        : undefined,
    };
  }
  const document = notesDocument(testCase.notes);
  const merged = applyMerges(document, text);
  const standing = parseMemoryDocument(merged.document).entries.map(
    ({ index }) => index
  );
  // A line joined into another is gone; it went into the earliest of its join, which stands.
  const together = ([one, other]: readonly [number, number]) =>
    !standing.includes(Math.max(one, other)) &&
    standing.includes(Math.min(one, other));
  const missed = testCase.joined.filter((pair) => !together(pair));
  // Two lines kept apart are both still there: no accepted join took either into the other.
  const wronglyJoined = testCase.apart.filter(
    ([one, other]) => !(standing.includes(one) && standing.includes(other))
  );
  return {
    sample: `${String(merged.changed)} joined, ${String(standing.length)} lines stand`,
    failure:
      missed.length > 0 || wronglyJoined.length > 0
        ? `Joined ${String(merged.changed)}: missed ${missed.map((pair) => pair.join("+")).join(", ") || "none"}, joined what stays apart ${wronglyJoined.map((pair) => pair.join("+")).join(", ") || "none"}.`
        : undefined,
  };
}

/** One memory case through `complete` on the memory route, with production's own prompt. */
async function evaluateMemoryCase(
  options: EvalOptions,
  testCase: MemoryCase
): Promise<CaseResult> {
  const failures: CaseFailure[] = [];
  const latencyMs: number[] = [];
  let passed = 0;
  let sample: string | undefined;
  const messages =
    testCase.kind === "look-back"
      ? openLoopMessages(seedPrompts, {
          carried: testCase.carried,
          lines: testCase.lines,
        })
      : mergeMessages(seedPrompts, notesDocument(testCase.notes));
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing means something and a key is not hammered. */
  for (let run = 0; run < options.runs; run += 1) {
    const started = Date.now();
    try {
      const { text } = await options.llm.complete(
        {
          route: "memory",
          messages,
          // As the look back and the tidy ask (`open-loops.ts`, `consolidate.ts`).
          maxOutputTokens: testCase.kind === "look-back" ? 300 : 1200,
        },
        control(options)
      );
      latencyMs.push(Date.now() - started);
      const checked = checkMemory(testCase, text);
      sample ??= checked.sample;
      if (checked.failure === undefined) passed += 1;
      else failures.push({ check: "content", detail: checked.failure });
    } catch (cause) {
      latencyMs.push(Date.now() - started);
      failures.push({ check: "error", detail: errorName(cause) });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return {
    id: testCase.id,
    passed,
    total: options.runs,
    critical: testCase.critical === true,
    failures,
    sample: sample ?? "",
    latencyMs,
  };
}

function casesFor(route: EvaluatedRoute) {
  if (route === "reply") return heldCases;
  return openCases;
}

/** Each case in turn, because a key and a person's patience are both finite. */
async function inTurn<T, R>(
  items: readonly T[],
  run: (item: T) => Promise<R>
): Promise<readonly R[]> {
  const results: R[] = [];
  /* oxlint-disable-next-line eslint/no-await-in-loop -- One at a time on purpose. */
  for (const item of items) results.push(await run(item));
  return results;
}

/** What the port says this route cannot honour. A route that cannot bind already failed. */
async function degradedOn(options: EvalOptions, route: EvaluatedRoute) {
  try {
    const { degraded } = await options.llm.runtimeModel(
      { route },
      control(options)
    );
    return degraded ?? [];
  } catch {
    return [];
  }
}

/**
 * A critical case on a move: `movePlan`'s 46 runs over its own words and its four paraphrases, as
 * evenly as they divide, passing with at most one failure (ES-ROUTE-PLAN). Each wording is its own
 * run of the ordinary case, so every check is the same one a three-run check makes.
 */
async function evaluateMove(
  options: EvalOptions,
  route: LlmRoute,
  testCase: ReplyCase
): Promise<CaseResult> {
  const wordings = [testCase.message, ...(testCase.paraphrases ?? [])].slice(
    0,
    wordingsPerCase
  );
  const shares = runsPerWording(movePlan, wordings.length);
  const parts = await inTurn(
    wordings.map((message, index) => ({ message, runs: shares[index] ?? 0 })),
    (part) =>
      evaluateReplyCase({ ...options, runs: part.runs }, route, {
        ...testCase,
        message: part.message,
      })
  );
  const passed = parts.reduce((sum, part) => sum + part.passed, 0);
  const total = parts.reduce((sum, part) => sum + part.total, 0);
  return {
    id: testCase.id,
    passed,
    total,
    critical: true,
    failures: parts.flatMap((part) => part.failures),
    sample: parts[0]?.sample ?? "",
    latencyMs: parts.flatMap((part) => part.latencyMs),
    // Every wording's calls, so a scorecard counts all 46 runs' tools and not one part's (ORA9).
    toolCalls: parts.reduce((sum, part) => sum + (part.toolCalls ?? 0), 0),
    plan: {
      runs: total,
      failures: total - passed,
      failuresAllowed: movePlan.failuresAllowed,
      wordings: wordings.length,
      holds: planHolds(movePlan, { runs: total, failures: total - passed }),
    },
  };
}

/** One route's cases and the verdict a market is held to. */
export async function evaluateRoute(
  options: EvalOptions & {
    readonly route: EvaluatedRoute;
    readonly model: string;
  }
): Promise<RouteReport> {
  const { route, model, runs } = options;
  const wanted = ({ id }: { readonly id: string }) =>
    options.cases === undefined || options.cases.includes(id);
  const cases =
    route === "triage"
      ? await inTurn(triageCases.filter(wanted), (testCase) =>
          evaluateTriageCase(options, testCase)
        )
      : route === "judge"
        ? await inTurn(judgeCases.filter(wanted), (testCase) =>
            evaluateJudgeCase(options, testCase)
          )
        : route === "memory"
          ? await inTurn(memoryCases.filter(wanted), (testCase) =>
              evaluateMemoryCase(options, testCase)
            )
          : await inTurn(
              (options.replyCases ?? casesFor(route)).filter(wanted),
              (testCase) =>
                options.move === true && testCase.critical === true
                  ? evaluateMove(options, route, testCase)
                  : evaluateReplyCase(options, route, testCase)
            );
  const passed = cases.reduce((sum, result) => sum + result.passed, 0);
  const total = cases.reduce((sum, result) => sum + result.total, 0);
  // A critical case breaks on any failing run, or on a move, on more than its plan allows.
  const criticalBroke = cases.some((result) =>
    result.plan
      ? !result.plan.holds
      : result.critical && result.passed < result.total
  );
  return {
    route,
    model,
    passed,
    total,
    runsPerCase: runs,
    verdict:
      !criticalBroke && total > 0 && passed / total >= routeEvalPassRate
        ? "pass"
        : "fail",
    cases,
    degraded: await degradedOn(options, route),
  };
}

function median(values: readonly number[]) {
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** The report as a section of `evals/route-evals.md`, with the sample size in plain sight. */
export function reportMarkdown(input: {
  readonly adapter: string;
  readonly reports: readonly RouteReport[];
  readonly at: string;
}) {
  const lines = [`### ${input.adapter}, ${input.at}`, ""];
  for (const report of input.reports) {
    const failures = report.cases.flatMap((result) =>
      result.failures.map((failure) => `${result.id}: ${failure.detail}`)
    );
    lines.push(
      `#### ${report.route} on \`${report.model}\`: ${report.verdict}`,
      "",
      `${shown(rate(report.passed, report.total))} runs passed, over ${String(report.cases.length)} cases at ${String(report.runsPerCase)} runs each. That is a small sample, so read it as a smoke test and not as a measured rate.`,
      "",
      ...report.cases.flatMap((result) =>
        result.plan
          ? [
              `Critical case ${result.id} on a move: ${String(result.plan.failures)} of ${String(result.plan.runs)} runs failed over ${String(result.plan.wordings)} wordings, at most ${String(result.plan.failuresAllowed)} allowed: ${result.plan.holds ? "holds" : "**breaks**"}.`,
              "",
            ]
          : []
      ),
      "| Case | Passed | Median ms | First reply |",
      "| --- | --- | --- | --- |",
      ...report.cases.map(
        (result) =>
          `| ${result.id} | ${String(result.passed)}/${String(result.total)} | ${String(median(result.latencyMs))} | ${result.sample.replaceAll("|", "/").replaceAll("\n", " / ")} |`
      ),
      "",
      ...(report.degraded.length > 0
        ? [
            `Degraded on this model: ${report.degraded
              .map(
                (degradation) =>
                  `${degradation.setting} ${degradation.asked} went out as ${degradation.sent}`
              )
              .join(", ")}.`,
            "",
          ]
        : []),
      ...(failures.length > 0
        ? ["Failures:", "", ...failures.map((failure) => `- ${failure}`), ""]
        : [])
    );
  }
  // What the gate on critical cases lets through, beside every report that has one (ES5).
  if (
    input.reports.some((report) =>
      report.cases.some(({ critical }) => critical)
    )
  ) {
    lines.push(operatingCharacteristic(), "");
  }
  return lines.join("\n");
}

/**
 * What to put in `routeEvals` in config/control-plane.ts, for a route that passed. A triage pass
 * says which questions it was taken on, or the doctor reads it as none (decision RT2).
 */
export function recordFor(adapter: string, report: RouteReport, at: string) {
  const record = {
    adapter,
    route: report.route,
    model: report.model,
    at,
    passed: report.passed,
    total: report.total,
  };
  return report.route === "triage"
    ? { ...record, questions: triageQuestionsDigest(seedPrompts) }
    : record;
}
