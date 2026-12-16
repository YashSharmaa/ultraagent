/**
 * Whether a compaction's summary kept what it must, for a market that has turned this on. The
 * framework hands nothing about a summary to anything, so this sits on the model it uses to write
 * one, and failing that call is what keeps the older text: the framework reports a failed
 * compaction and goes on with what it had. It only ever fails the first try for a conversation,
 * because a history that can never be compacted is worse than one that lost a line.
 */
import type { EveLanguageModel } from "eve";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { turnPrompts } from "@agent/lib/registry/turn";
import { ownEntry } from "@core/control-plane/decide";
import {
  compactionCacheKey,
  factWasLost,
  keptInput,
  keptFrom,
  keptQuestion,
} from "@core/judge/compaction";
import { withoutModeNotes } from "@core/turn/eq/modes";
import { promptSchema as messagesSchema } from "@core/turn/tool-results";
import { db } from "@db";
import { memoryOfWorkspace } from "@db/services/memory-documents";
import { openTasksOfConversation } from "@db/services/tasks";
import { noteSummaryWritten } from "../messaging/taint";
import { logFailure, traceMetric } from "../messaging/trace";
import type { TurnAttributes } from "../messaging/attributes";

/** The framework's own words at the head of its summary prompt, at the version we pin. */
const summaryPromptMarker = "CONTEXT CHECKPOINT COMPACTION";
const eachFactMs = 1500;
const mostFacts = 12;
/** Conversations whose summary has been sent back once. One try each, on this process. */
const sentBack = new Set<string>();
const sentBackLimit = 2000;

const resultSchema = z.looseObject({ content: z.array(z.unknown()) });
const textPartSchema = z.looseObject({
  type: z.literal("text"),
  text: z.string(),
});
const streamedSchema = z.looseObject({ stream: z.instanceof(ReadableStream) });
const textDeltaSchema = z.looseObject({
  type: z.literal("text-delta"),
  delta: z.string(),
});

/** A summary on a person's turn whose words could not be read, so nothing could check it. */
class SummaryUnreadableError extends Error {
  constructor() {
    super("The summary could not be read, so it was not used.");
    this.name = "SummaryUnreadableError";
  }
}

/** A whole answer's text, as the framework would take it. */
function textOf(result: z.infer<typeof resultSchema>) {
  return result.content
    .flatMap((part) => {
      const parsed = textPartSchema.safeParse(part);
      return parsed.success ? [parsed.data.text] : [];
    })
    .join("");
}

/**
 * A summary's stream, passed on part for part, with its words read on the way. Before it ends, the
 * whole summary goes through `noteSummaryWritten`, which labels the session if it carries what was
 * read; if that label cannot be written, the stream fails, the framework counts the compaction as
 * failed, and the session keeps the history it had (SEC-KEEP-LABEL (b), decision LA3).
 */
function summaryChecked(
  streamed: z.infer<typeof streamedSchema>,
  turn: TurnAttributes
) {
  let text = "";
  const stream = streamed.stream.pipeThrough(
    new TransformStream<unknown, unknown>({
      transform(part, controller) {
        const delta = textDeltaSchema.safeParse(part);
        if (delta.success) text += delta.data.delta;
        controller.enqueue(part);
      },
      async flush() {
        await noteSummaryWritten(turn, text);
      },
    })
  );
  return { ...streamed, stream };
}

class SummaryLostFactsError extends Error {
  constructor() {
    super("The summary lost something it had to keep.");
    this.name = "SummaryLostFactsError";
  }
}

async function factsToKeep(turn: TurnAttributes, workspaceId: string) {
  const [tasks, memory] = await Promise.all([
    openTasksOfConversation(db, turn.conversationId),
    memoryOfWorkspace(db, workspaceId).catch((): readonly string[] => []),
  ]);
  const notes = memory
    .flatMap((document) => document.split("\n"))
    .map((line) => line.replace(/^[-•*\d.\s]+/u, "").trim())
    .filter((line) => line !== "");
  return [
    ...tasks.map(({ label }) => `A job is still running: ${label}`),
    ...notes,
  ].slice(0, mostFacts);
}

async function assertSummaryKept(
  turn: TurnAttributes,
  workspaceId: string,
  summary: string
) {
  const facts = await factsToKeep(turn, workspaceId);
  const llm = productionComposition.stackFor(turn.market).llm;
  // A registry this process could not read says nothing about what was kept, as a failed call.
  const prompts = await turnPrompts(turn).catch((cause: unknown) => {
    logFailure("compaction check", cause);
    return undefined;
  });
  const answers =
    prompts === undefined
      ? []
      : await Promise.all(
          facts.map((fact) => {
            const question = keptQuestion(prompts);
            return llm
              .decide(
                {
                  route: "judge",
                  family: "judge",
                  input: keptInput({ summary, fact }),
                  questions: [question],
                  oneJudgment: [question],
                  promptCacheKey: compactionCacheKey(prompts),
                },
                {
                  market: turn.market,
                  signal: AbortSignal.timeout(eachFactMs),
                  correlationHash: turn.subjectHash,
                }
              )
              .then(({ answers: [answer] }) => answer)
              .catch((cause: unknown) => {
                logFailure("compaction check", cause);
                return undefined;
              });
          })
        );
  const line = prompts === undefined ? undefined : keptFrom(prompts);
  const lost =
    line === undefined
      ? 0
      : answers.filter((answer) => factWasLost(answer, line)).length;
  traceMetric("judge.compaction_check", 1, {
    market: turn.market,
    outcome: lost > 0 ? "lost" : "kept",
  });
  if (lost === 0 || sentBack.has(turn.conversationId)) return;
  if (sentBack.size >= sentBackLimit) sentBack.clear();
  sentBack.add(turn.conversationId);
  throw new SummaryLostFactsError();
}

/** The framework's call stays opaque to an app. Its prompt is the one field read here. */
const summaryCallSchema = z.looseObject({ prompt: messagesSchema });

/** A call to the model, as the framework makes it: opaque to an app, and parsed where read. */
type ModelCall = Parameters<EveLanguageModel["doGenerate"]>[0];

/** Whether a call is the framework writing a summary, read from its own system words alone. */
function writesSummary(options: ModelCall) {
  const call = summaryCallSchema.safeParse(options);
  return (
    call.success &&
    call.data.prompt.some(
      (message) =>
        message.role === "system" &&
        (z.string().safeParse(message.content).data ?? "").includes(
          summaryPromptMarker
        )
    )
  );
}

/**
 * A summary's call with every line the EQ round added to a turn's note left out of the transcript
 * it is written from, so a reading for one reply never outlives the session's own copy of it
 * (EQ3). Only text is changed, and only the lines that open with the note's marker.
 */
export function summaryWithoutModeNotes<TCall>(options: TCall): TCall {
  const call = summaryCallSchema.safeParse(options);
  if (!call.success) return options;
  const prompt = call.data.prompt.map((message) => {
    const parts = z.array(z.unknown()).safeParse(message.content);
    if (message.role !== "user" || !parts.success) return message;
    const content = parts.data.map((part) => {
      const text = textPartSchema.safeParse(part);
      return text.success
        ? Object.assign({}, text.data, {
            text: withoutModeNotes(text.data.text),
          })
        : part;
    });
    return Object.assign({}, message, { content });
  });
  // The same call, with its prompt replaced by one of the same shape, part for part.
  return Object.assign({}, options, { prompt });
}

/**
 * The same model, with what a summary is written from kept to what may outlive a turn, and its
 * summaries read on the way back: on every person's turn, for whether they carry what the session
 * read (decision LA3), and where a market asks for that, for whether they kept what they had to.
 */
export async function withSummariesChecked(
  model: EveLanguageModel,
  turn: TurnAttributes | undefined,
  workspaceId: string | undefined
): Promise<EveLanguageModel> {
  const { plane } = await productionComposition.source.effective();
  const checked =
    turn !== undefined &&
    workspaceId !== undefined &&
    ownEntry(plane.markets, turn.market)?.features.judgeCompaction === true;
  return {
    ...model,
    doGenerate: async (options) => {
      if (!writesSummary(options)) return model.doGenerate(options);
      const result = await model.doGenerate(summaryWithoutModeNotes(options));
      if (turn !== undefined) {
        const text = textOf(resultSchema.parse(result));
        await noteSummaryWritten(turn, text);
        if (checked) await assertSummaryKept(turn, workspaceId, text);
      }
      return result;
    },
    doStream: async (options) => {
      if (!writesSummary(options)) return model.doStream(options);
      const result = await model.doStream(summaryWithoutModeNotes(options));
      // The framework writes its summaries as a stream (eve rc.8's `streamCompactionSummary`).
      if (turn === undefined) return result;
      const streamed = streamedSchema.safeParse(result);
      if (!streamed.success) throw new SummaryUnreadableError();
      return summaryChecked(streamed.data, turn);
    },
  };
}
