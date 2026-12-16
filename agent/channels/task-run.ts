import { defineChannel, POST } from "eve/channels";
import { SessionNotActiveError } from "eve/sessions";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { taskAddress } from "@core/orchestration/task";
import {
  carriedTurn,
  isAnswerWords,
  respondFrom,
  sendFrom,
  workerAnswer,
} from "@agent/lib/registry/eve-words";
import type { AnswerWords } from "@agent/lib/registry/eve-words";

const targetSchema = z.strictObject({
  taskId: formats.uuid(),
  // Which try this is for. Each has a session of its own.
  attempt: z.number().int().positive(),
  // Stop what it is doing, and let the session go with what it read.
  end: z.boolean().optional(),
  // A person's answer to what it was waiting on, with the words a no or a question carries: only as
  // the registry's door made them, here in the very call that sent them (registry batch 7b, PRG235).
  answer: z
    .strictObject({
      interactionId: z.string(),
      optionId: z.string(),
      words: z.custom<AnswerWords>(isAnswerWords).optional(),
    })
    .optional(),
  // The worker's next turn, only as the registry's door made it, carried here in the very call that
  // sent it, since eve's own message on this send is empty (the fix round's cold check, PRG265).
  carried: carriedTurn,
});

/** Nothing there to stop or to end is what this was asked for anyway. */
function unlessNotThere(cause: unknown) {
  if (!SessionNotActiveError.is(cause)) throw cause;
}

/**
 * Where a worker's session lives. This is why a job does not hold the conversation: the framework
 * keeps a turn open for as long as a task of its session works, so a job here is its own session,
 * on its own channel, woken from a row. It has no route and no handler that can reach a person.
 */
export default defineChannel({
  // The framework drops a channel with no route at all, and nothing outside has a way in here.
  routes: [
    POST("/internal/tasks/none", () =>
      Promise.resolve(new Response(null, { status: 404 }))
    ),
  ],
  // A correction joins the worker's turn at its next step, and starts nothing over.
  turnPolicy: "steer",
  audience({ caller }) {
    return caller.type === "principal" && caller.principal.kind === "user"
      ? "private"
      : "unknown";
  },
  async receive(input, { from }) {
    const target = targetSchema.parse(input.target);
    const source = from(taskAddress(target.taskId, target.attempt));
    if (target.end) {
      await source.cancel().catch(unlessNotThere);
      return source.end({ reason: "This work has ended." });
    }
    if (target.answer) {
      return respondFrom(source, workerAnswer(target.answer), {
        auth: input.auth,
        idempotencyKey: input.idempotencyKey,
      });
    }
    return sendFrom(source, target.carried, {
      auth: input.auth,
      idempotencyKey: input.idempotencyKey,
      title: input.title,
      turnPolicy: input.turnPolicy,
    });
  },
});
