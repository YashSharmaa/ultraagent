/**
 * A worker reads only what bears on its job: search results and the parts of a page are each asked
 * about on the decision model, on the judge's chain, before the worker's model sees them. It never
 * waits long and never fails a read: a late or failed answer keeps everything.
 */
import type { SessionContext } from "eve/context";
import { productionComposition } from "@compose/production";
import { promptsFor } from "@agent/lib/registry/call";
import {
  itemQuestions,
  keptItems,
  keptParts,
  pageParts,
  relevanceInput,
} from "@core/research/relevance";
import { relevanceArtifact, relevanceCacheKey } from "@core/turn/questions";
import { db } from "@db";
import { readTask } from "@db/services/tasks";
import { logFailure } from "../messaging/trace";
import { taskWorkerIdentity } from "../orchestration/identity";
import { turnPrompts } from "../registry/turn";

type SessionAuth = SessionContext["session"]["auth"];

const relevanceMs = 2500;

async function ask(
  auth: SessionAuth,
  what: "search result" | "part of a page",
  items: readonly string[]
) {
  const identity = taskWorkerIdentity(auth);
  if (!identity || items.length === 0) return undefined;
  const task = await readTask(db, identity.taskId);
  if (!task) return undefined;
  try {
    // The questions' words are the registry's current view for the market: one this process cannot
    // read fails as the call does, and a failed call keeps everything (PRG80).
    const prompts = await turnPrompts({ market: identity.market });
    const questions = itemQuestions(prompts, what, items);
    const result = await productionComposition
      .stackFor(identity.market)
      .llm.decide(
        {
          route: "judge",
          family: "judge",
          input: relevanceInput(
            await promptsFor({ market: identity.market }),
            task
          ),
          questions,
          oneJudgment: questions,
          promptCacheKey: prompts.cacheKeyOf(relevanceCacheKey, [
            relevanceArtifact,
          ]),
          alreadyPaidFor: true,
        },
        {
          market: identity.market,
          signal: AbortSignal.timeout(relevanceMs),
          correlationHash: identity.subjectHash,
          trace: { traceId: identity.traceId, artifactSet: prompts.set },
        }
      );
    return result.answers;
  } catch (cause) {
    logFailure("relevance", cause);
    return undefined;
  }
}

/** The results that bear on a worker's job, and how many were left out. Everything, outside one. */
export async function relevantResults<T>(
  auth: SessionAuth,
  results: readonly T[],
  describe: (result: T) => string
) {
  if (!taskWorkerIdentity(auth) || results.length <= 1) {
    return { results, leftOut: 0 };
  }
  const answers = await ask(auth, "search result", results.map(describe));
  const kept = new Set(keptItems(results.length, answers));
  const relevant = results.filter((_, index) => kept.has(index));
  return { results: relevant, leftOut: results.length - relevant.length };
}

/** The parts of a page that bear on a worker's job. The whole page, outside one. */
export async function relevantText(auth: SessionAuth, text: string) {
  if (!taskWorkerIdentity(auth)) return { text, leftOut: 0 };
  const parts = pageParts(text);
  if (parts.length <= 2) return { text, leftOut: 0 };
  const answers = await ask(auth, "part of a page", parts);
  const kept = keptParts(parts, answers);
  return { text: kept.join("\n\n"), leftOut: parts.length - kept.length };
}
