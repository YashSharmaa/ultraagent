/**
 * What a turn's memory recall is worded from, and recorded under (the cold check on batch 7b,
 * decisions PRG256 and PRG257). eve hands each recalled message to the model as a message of its
 * own on every turn, so since the cold check its words are the registry's (`note/memory.*`), taken
 * only through the door (`personWords`), and eve's declaration takes nothing else
 * (`patches/eve@1.0.0-rc.8.patch`). The view is the turn's own, or a routine's market's, or the
 * deployed seeds where the registry cannot be read (PRG47); the door records the words under the
 * conversation the gate reads the session's call against: the person's own on their turn, a
 * routine's own chat on its run, and none on the framework's own channel.
 */
import type { SessionContext } from "eve/context";
import { keepOut as keepOutSettings } from "@config/settings";
import { joinRegistered } from "@core/control-plane/registry/join";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { RegisteredText } from "@core/ports/registered-text";
import {
  activeKeepOut,
  keepOutUntil,
  keepOutWords,
} from "@core/safety/keep-out";
import type { KeepOutRule } from "@core/safety/keep-out";
import { db } from "@db";
import { jobOfRun } from "@db/services/scheduled-agent-jobs";
import { readTask } from "@db/services/tasks";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { promptsFor } from "@agent/lib/registry/call";
import { personWords } from "@agent/lib/registry/eve-words";
import { scheduledRunIdentity } from "@agent/lib/schedules/identity";

type SessionAuth = SessionContext["session"]["auth"];

/**
 * The view a recall is worded from, and the conversation its words go on the ledger under: the
 * one the gate reads that session's calls against (`agent/agent.ts`), a person's turn's own, a
 * task's worker's task's, a routine run's chat, and none on the framework's own channel or where
 * the record cannot be read, so the gate then counts them (fail closed).
 */
export async function recallSession(auth: SessionAuth): Promise<{
  readonly prompts: RegistryView;
  readonly ledger: { readonly conversationId: string | null };
}> {
  const turn = turnAttributes(auth);
  if (turn !== undefined) {
    return {
      prompts: await promptsFor({ market: turn.market, turnKey: turn.turnKey }),
      ledger: { conversationId: turn.conversationId },
    };
  }
  const worker = taskWorkerIdentity(auth);
  if (worker !== undefined) {
    const task = await readTask(db, worker.taskId).catch((cause: unknown) => {
      logFailure("memory recall", cause);
      return undefined;
    });
    return {
      prompts: await promptsFor({
        market: worker.market,
        taskId: worker.taskId,
      }),
      ledger: { conversationId: task?.conversationId ?? null },
    };
  }
  const run = scheduledRunIdentity(auth);
  const job =
    run === undefined
      ? undefined
      : await jobOfRun(run.runId).catch((cause: unknown) => {
          logFailure("memory recall", cause);
          return undefined;
        });
  return {
    prompts: await promptsFor({ market: job?.market ?? "" }),
    ledger: {
      conversationId:
        job === undefined || job.conversationChannel === "eve"
          ? null
          : job.conversationId,
    },
  };
}

/** One recalled message, as eve's patched memory takes it: the registry's words, recorded first. */
export async function recalledMessage(
  id: string,
  text: RegisteredText,
  ledger: { readonly conversationId: string | null }
) {
  return { id, content: await personWords(text, ledger) };
}

const dayMs = 24 * 60 * 60_000;

/**
 * What they ruled out, as the model is told it on every turn (AE40): the kinds, until when, and
 * what to do when someone asks for one. Shown so it can be said back and lifted like any memory.
 * Every word of ours is a seed's (`note/memory.keep-out.*`), each kind one of the seeds' own, so
 * the line reads byte for byte as it did (PRG256).
 */
export function keptOutLine(
  prompts: RegistryView,
  rules: readonly KeepOutRule[],
  now: number
): RegisteredText | undefined {
  const live = activeKeepOut(rules, now, keepOutSettings.errandDays);
  const shown = rules
    .filter((rule) => live.includes(rule.category))
    .map((rule, at) => {
      const until = keepOutUntil(rule, keepOutSettings.errandDays);
      // Days left, not a date: a date read off an instant needs their clock (OS-5).
      const left =
        until === undefined
          ? undefined
          : Math.max(1, Math.ceil((until - now) / dayMs));
      return keptOutKind(prompts, keepOutWords[rule.category], left, at > 0);
    });
  const [first, ...rest] = shown;
  if (first === undefined) return undefined;
  return joinRegistered(
    [
      joinRegistered(
        [
          prompts.text("note/memory.keep-out.lead"),
          joinRegistered([first, ...rest], ""),
        ],
        " "
      ),
      prompts.text("note/memory.keep-out.tail"),
    ],
    ""
  );
}

/** One kind they kept out, and for how long, after a comma where one came before it. */
function keptOutKind(
  prompts: RegistryView,
  kind: string,
  left: number | undefined,
  more: boolean
) {
  if (left === undefined) {
    return more
      ? prompts.text("note/memory.keep-out.more.always", { kind })
      : prompts.text("note/memory.keep-out.always", { kind });
  }
  if (left === 1) {
    return more
      ? prompts.text("note/memory.keep-out.more.day", { kind, days: left })
      : prompts.text("note/memory.keep-out.day", { kind, days: left });
  }
  return more
    ? prompts.text("note/memory.keep-out.more.days", { kind, days: left })
    : prompts.text("note/memory.keep-out.days", { kind, days: left });
}
