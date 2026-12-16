/**
 * Registry batch 7 (decisions PRG221 and PRG222): every builder of a message our code sends into a
 * running session hands back `RegisteredText`, and every sender of ours takes it, so words written
 * in code in their place do not compile. eve's own `ctx.continue` and `send` take any string, which
 * the type cannot reach: `local-registry/no-written-session-message` holds each of those to
 * `registeredWords(...)` of registered text, a message with no words, or one its list names. Each
 * `@ts-expect-error` below fails `tsc` the day a plain string fits again; nothing here runs a
 * session.
 */
import type { ScheduleToFn } from "eve/schedules";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { JudgeOutcome } from "@core/judge/verdict";
import { registeredWords } from "@core/ports/registered-text";
import type { TaskRow } from "@db/services/tasks";
import { seedPrompts } from "@tests/helpers/prompts";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

describe("a message our code sends a running session", () => {
  it("does not compile as words written in code where the registry's go", async () => {
    const { sendToWorker, workerMessage } =
      await import("@agent/lib/orchestration/control");
    const { scheduledRunMessage } =
      await import("@agent/lib/schedules/dispatch");
    const { tellSiblingsOf } = await import("@agent/lib/errands/siblings");
    const { rerunNote } = await import("@core/judge/chat");
    const to = vi.fn<ScheduleToFn>();
    // Never read: each call below is only compiled.
    const task = z.custom<TaskRow>().parse({});
    // A worker's first message takes the job's words by their pieces (registry batch 7b).
    const words = z.custom<Parameters<typeof workerMessage>[1]>().parse({});
    const refused: unknown[] = [
      // @ts-expect-error A change steered into a running worker, written in code, is not registered text.
      () => sendToWorker(to, task, "They just changed this: blue.", "key"),
      () =>
        workerMessage(
          seedPrompts,
          words,
          10_000,
          // @ts-expect-error A resumed job's note written in code is not registered text either.
          "Before a restart, it got this far."
        ),
      () =>
        scheduledRunMessage(
          seedPrompts,
          // @ts-expect-error A scheduled run's opening written in code is not registered text.
          { opening: "Complete this task.", task: [] },
          new Date(0)
        ),
      () =>
        tellSiblingsOf(
          seedPrompts,
          task,
          // @ts-expect-error A sibling's line is the registry's, so a steer that takes a string does not fit.
          (_id: string, _message: string) => Promise.resolve()
        ),
      // @ts-expect-error eve's string comes only from registered text: registeredWords takes nothing else.
      () => registeredWords("Your last reply was wrong."),
      (): JudgeOutcome => ({
        action: "retry",
        verdict: "partial",
        // @ts-expect-error The judge's note to a worker is the registry's words, never a string.
        gap: "This is not ready to go to them.",
        stood: [],
      }),
    ];
    expect(refused).toHaveLength(6);
    // And what a builder hands back is the registry's, by its private field.
    expect(rerunNote(seedPrompts, "does_not_answer").id).toBe(
      "message/chat-check.rerun.does-not-answer"
    );
  });
});
