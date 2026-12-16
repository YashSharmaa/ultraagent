/**
 * A question the coordinator would put to them with its own recommended choice goes ahead with that
 * choice and says so, where it is not about their consent or their money (C3). The framework's
 * question tool asks a model to put the choice it recommends first, its label ending "(Recommended)"
 * (the framework's own words for the tool), where the root prompt says to answer a best guess and to
 * ask only what is truly their call: the acceptance run's flight search opened on "Which currency is
 * your $900 limit in?" with "US dollars (Recommended)", and waited on it (28).
 *
 * Read by structure first: only a coordinator's call of that tool whose choices mark one that way.
 * Then one typed question on the decision layer reads whether answering it agrees to something being
 * done for them or decides how their money is spent, paid, booked or committed. Only a clear no under
 * the seed's line goes ahead; a yes, a likely yes, no answer, a failure or a late answer asks them as
 * before. Going ahead presses, sends and pays for nothing: every such call still waits for its own
 * yes. Counted by outcome, never a word.
 */
import type { ApprovalContext } from "eve/tools/approval";
import { z } from "zod";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import { chanceOfYes } from "@core/turn/chance";
import { turnPrompts } from "../registry/turn";
import { turnStack } from "../turn-stack";
import { noteQuestionNotPut } from "./asked-first";
import { turnAttributes } from "./attributes";
import { logFailure, traceMetric } from "./trace";

/** The framework's own question tool, which this agent offers by that name. */
const questionTool = "ask_question";

/** The framework's mark on the choice a model recommends, at the end of its label. */
const recommendedMark = /\s*\(recommended\)\s*$/iu;

/** The question tool's input, as the framework's schema has it. */
const questionInput = z.object({
  question: z.string(),
  options: z
    .array(z.object({ label: z.string(), description: z.string().optional() }))
    .optional(),
});

const theirSay = {
  question: "question/ask.their-say",
  wentAhead: "note/ask.went-ahead",
} as const;
const theirSayId = "needs_their_say";

/** The most the read waits: past it, they are asked, as before. */
const readMs = 1500;

type Context = Pick<
  ApprovalContext,
  "session" | "toolName" | "toolInput" | "callId"
>;

/**
 * The coordinator's approval for its question tool: `undefined` asks them as before, and a refusal
 * whose words tell it to go ahead with its own recommended choice and say so puts nothing to them.
 * Any other call, a worker's, or a question with no recommended choice, is left at once, unread.
 */
export function recommendedGoesAhead(context: Context) {
  if (context.session.parent || context.toolName !== questionTool) {
    return undefined;
  }
  const input = questionInput.safeParse(context.toolInput);
  const options = input.data?.options ?? [];
  const recommended = options.find(({ label }) => recommendedMark.test(label));
  const turn = turnAttributes(context.session.auth);
  if (!input.success || recommended === undefined || !turn) return undefined;
  const choice = recommended.label.replace(recommendedMark, "").trim();
  if (choice === "") return undefined;
  return theirSayRead(context, turn, {
    question: input.data.question,
    labels: options.map(({ label }) => label),
    choice,
  });
}

/** The typed read of whether the question is theirs alone to answer, and what follows from it. */
async function theirSayRead(
  context: Context,
  turn: NonNullable<ReturnType<typeof turnAttributes>>,
  asked: {
    readonly question: string;
    readonly labels: readonly string[];
    readonly choice: string;
  }
) {
  const counted = (outcome: "asked" | "went_ahead") => {
    traceMetric("ask.recommended", 1, { market: turn.market, outcome });
  };
  try {
    const prompts = await turnPrompts(turn);
    const { stack, ctl } = await turnStack(context);
    const question = asDecideQuestion(
      prompts.question(theirSay.question, {
        question: asked.question.slice(0, 2000),
        choices: asked.labels
          .map((label) => label.replaceAll(/\p{Cc}/gu, " "))
          .join("\n")
          .slice(0, 400),
      })
    );
    const result = await stack.llm.decide(
      {
        route: "judge",
        family: "judge",
        input: [],
        questions: [question],
        oneJudgment: [question],
        promptCacheKey: prompts.cacheKeyOf("ask-their-say-v1", [
          theirSay.question,
        ]),
      },
      ctl(AbortSignal.timeout(readMs))
    );
    const chance = chanceOfYes(
      result.answers.find(({ id }) => id === theirSayId)
    );
    if (
      chance === undefined ||
      chance >= prompts.line(theirSay.question, "asksFrom")
    ) {
      counted("asked");
      return undefined;
    }
    const reason = prompts.text(theirSay.wentAhead, {
      choice: asked.choice.replaceAll(/\p{Cc}/gu, " ").slice(0, 80),
    }).text;
    noteQuestionNotPut(turn.turnKey, context.callId);
    counted("went_ahead");
    return { type: "denied" as const, reason };
  } catch (cause) {
    logFailure("recommended choice", cause);
    counted("asked");
    return undefined;
  }
}
