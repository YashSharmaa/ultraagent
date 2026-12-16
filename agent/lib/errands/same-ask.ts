/**
 * Whether a loose end is the very ask a job is (OWN234, the verifier's medium on OWN208): two
 * shared label words only pick which loose ends are read, never decide. "Send Delhi flight receipt
 * to accountant" shares two words with the job "Delhi Friday flight" and is another promise, so a
 * loose end beside a job is that job only on the decision layer's clear yes to one typed question
 * from the registry (`question/errand.loose-end-same-ask`). None, an unsure, a late or a failed
 * reading is no: the loose end stays its own, as it was kept. The labels are a reading's words about
 * their messages and our planner's about their request, so they go through the content screen as a
 * background read first (SCV1, canaryPipelines); a read the screen held or could not read is no
 * answer. Never throws.
 */
import { productionComposition } from "@compose/production";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import { channelIdSchema } from "@core/control-plane/types";
import type { DecideQuestion } from "@core/ports/llm";
import { settledAt } from "@core/turn/chance";
import { quickThresholds } from "@core/turn/questions";
import { passedBackgroundRead } from "@agent/lib/messaging/screen";
import { logFailure } from "@agent/lib/messaging/trace";
import { turnPrompts } from "@agent/lib/registry/turn";

/** How long the reading may take; past it, nothing is the same ask. */
const sameAskMs = 3000;
/** The most loose ends read beside one job in one call. */
const mostLooseEndsRead = 6;
const sameAskPrefix = "loose_end_same_";
/** Stable per question set, never per person. */
const sameAskCacheKey = "loose-end-same-ask-v1";

/** One typed question per loose end read: is it the same ask as the job? */
function looseEndSameAskQuestions(
  prompts: RegistryView,
  count: number
): readonly DecideQuestion[] {
  return Array.from({ length: Math.min(count, mostLooseEndsRead) }, (_, at) =>
    asDecideQuestion(
      prompts.question("question/errand.loose-end-same-ask", {
        number: at + 1,
      }),
      { id: `${sameAskPrefix}${String(at)}` }
    )
  );
}

/**
 * For each loose end, in order, whether the decision layer clearly says it is the job's own ask.
 * The labels are screened before any model reads them, and asked about only as the screen passed
 * them.
 */
export async function sameAskAsJob(input: {
  readonly job: string;
  readonly looseEnds: readonly {
    readonly label: string;
    readonly waitingOn: "us" | "them";
  }[];
  readonly market: string;
  readonly channel: string;
  readonly subjectHash: string;
  readonly turnKey?: string | undefined;
  readonly taskId?: string | undefined;
}): Promise<readonly boolean[]> {
  const read = input.looseEnds.slice(0, mostLooseEndsRead);
  if (read.length === 0) return input.looseEnds.map(() => false);
  const stack = productionComposition.stackFor(input.market);
  const ctl = () => ({
    market: input.market,
    signal: AbortSignal.timeout(sameAskMs),
    correlationHash: input.subjectHash,
  });
  const answers = await passedBackgroundRead(
    stack.contentScreen,
    JSON.stringify({
      job: input.job.slice(0, 300),
      loose_ends: read.map((loose, at) => ({
        loose_end: at + 1,
        says: loose.label.slice(0, 300),
        waiting_on: loose.waitingOn,
      })),
    }),
    "tool_result",
    ctl()
  )
    .then(async (screened) => {
      // Held or unread by the screen: nothing is asked, and nothing is the same ask.
      if (screened === undefined) return undefined;
      const prompts = await turnPrompts({
        turnKey: input.turnKey,
        taskId: input.taskId,
        market: input.market,
      });
      const questions = looseEndSameAskQuestions(prompts, read.length);
      return stack.llm.decide(
        {
          route: "triage",
          family: "message",
          channel: channelIdSchema.safeParse(input.channel).data,
          input: [
            {
              role: "user",
              content: [{ type: "text", text: screened.text }],
            },
          ],
          questions,
          oneJudgment: questions,
          promptCacheKey: sameAskCacheKey,
        },
        ctl()
      );
    })
    .then((result) => result?.answers)
    .catch((cause: unknown) => {
      logFailure("loose end same ask", cause);
      return undefined;
    });
  return input.looseEnds.map(
    (_, at) =>
      at < read.length &&
      settledAt(
        answers?.find(({ id }) => id === `${sameAskPrefix}${String(at)}`),
        { yesFrom: quickThresholds.yes, noBelow: quickThresholds.no }
      ) === "yes"
  );
}
