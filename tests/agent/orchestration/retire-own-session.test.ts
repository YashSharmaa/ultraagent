/**
 * "[messaging] task stop failed" for a task that had finished (decision OPS3-3). A worker's
 * `turn.settled` hook concludes its task, and the delivery that follows retires every worker of the
 * tree, its own session among them. The framework ends a session only once that session lets go of
 * its inbox, which it does when its hook returns, so a hook that waited on its own end waited the
 * framework's 30 seconds and failed with a bare `Error` (`waitForSessionHooksRelease`, eve rc.8).
 *
 * The fake framework here keeps that one rule: ending a session whose hook is running waits for the
 * hook to return, and fails with a bare `Error` if it never does within its timeout. So:
 * - a hook that retires its own session returns at once, nothing is logged, and the session is let
 *   go and marked retired once the hook has returned;
 * - a session that has ended already says so with `SessionNotActiveError`, and nothing is logged;
 * - a real failure, in a hook or outside one, is still logged as "task stop".
 */
import { SessionNotActiveError } from "eve/sessions";
import type { Delivery } from "eve/sessions";
import type { ScheduleToFn } from "eve/schedules";
import { targetSink } from "@tests/helpers/eve-sinks";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { markSessionRetired as MarkSessionRetired } from "@db/services/tasks";

const seen = vi.hoisted(() => {
  const failures: string[] = [];
  const retired: string[] = [];
  return { failures, retired };
});

vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: (where: string) => {
    seen.failures.push(where);
  },
  withTrace: <T>(_trace: { readonly traceId: string }, work: () => T) => work(),
}));
vi.mock("@agent/channels/task-run", () => ({ default: {} }));
vi.mock("@agent/lib/schedules/request", () => ({
  postScheduledRunRoute: () => Promise.resolve(new Response(null)),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({ browser: { destroy: () => Promise.resolve() } }),
  },
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/browsers", () => ({
  browserSessionsOfTask: () => Promise.resolve([]),
  forgetTaskBrowserSession: () => Promise.resolve(),
}));
vi.mock("@db/services/tasks", () => ({
  claimTask: () => Promise.resolve(undefined),
  evidenceOfTask: () => Promise.resolve([]),
  listQueuedTasks: () => Promise.resolve([]),
  markSessionRetired: (
    ...[, taskId]: Parameters<typeof MarkSessionRetired>
  ) => {
    seen.retired.push(taskId);
    return Promise.resolve();
  },
  readTask: () => Promise.resolve(undefined),
  setTaskSession: () => Promise.resolve(),
}));
vi.mock("@agent/lib/live/watch", () => ({
  heldThroughTakeOver: () => Promise.resolve(false),
}));
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerAuth: () => null,
}));
vi.mock("@agent/lib/orchestration/terminal", () => ({
  noteTaskStarted: () => undefined,
}));
vi.mock("@agent/lib/errands/siblings", () => ({
  siblingsNoteOf: () => Promise.resolve(undefined),
}));

const { asWorkerSession, retireWorkers } =
  await import("@agent/lib/orchestration/control");

/** What `retireSession` names on the task channel: the task and its try. */
const targetSchema = z.object({ taskId: z.string(), attempt: z.number() });

function keyOf(taskId: string, attempt: number) {
  return `${taskId}:${String(attempt)}`;
}

/**
 * The framework as far as ending a session goes. A session whose hook is running holds its inbox,
 * and an end waits for it to let go, or fails as eve's does after `timeoutMs`.
 */
function fakeFramework(options: {
  readonly ended?: ReadonlySet<string>;
  readonly broken?: ReadonlySet<string>;
  readonly timeoutMs?: number;
}) {
  const releases = new Map<string, PromiseWithResolvers<undefined>>();
  const to = vi.fn<ScheduleToFn>((_channel, target) => ({
    send: targetSink(async () => {
      const { taskId, attempt } = targetSchema.parse(target);
      if (options.ended?.has(taskId)) throw new SessionNotActiveError();
      const release = releases.get(keyOf(taskId, attempt))?.promise;
      if (release) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          release,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(
                new Error(
                  `Timed out waiting for session "${taskId}" to release inbox.`
                )
              );
            }, options.timeoutMs ?? 300);
          }),
        ]).finally(() => {
          clearTimeout(timer);
        });
      }
      if (options.broken?.has(taskId)) throw new Error("The world is down.");
      return {
        deliveryId: `delivery-${taskId}`,
        result: vi.fn<Delivery["result"]>(),
        sessionId: `session-${taskId}`,
        stream: vi.fn<Delivery["stream"]>(),
      };
    }),
  }));
  /** A hook of that worker's own session: it holds the inbox until it returns. */
  async function hook(
    worker: { readonly taskId: string; readonly attempt: number },
    work: () => Promise<void>
  ) {
    const key = keyOf(worker.taskId, worker.attempt);
    releases.set(key, Promise.withResolvers<undefined>());
    try {
      await asWorkerSession(worker, work);
    } finally {
      releases.get(key)?.resolve(undefined);
      releases.delete(key);
    }
  }
  return { to, hook };
}

const own = { id: "a0000000-0000-4000-8000-000000000001", attempts: 1 };
const sibling = { id: "a0000000-0000-4000-8000-000000000002", attempts: 2 };

async function settled(ms = 50) {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

beforeEach(() => {
  seen.failures.length = 0;
  seen.retired.length = 0;
});

describe("retiring a finished worker's session", () => {
  it("lets a hook retire its own session without waiting on itself, and logs nothing", async () => {
    const framework = fakeFramework({ timeoutMs: 300 });
    const started = Date.now();
    await framework.hook({ taskId: own.id, attempt: 1 }, async () => {
      // As a delivery does: every worker of the tree, its own session among them.
      await retireWorkers([own, sibling], framework.to);
    });
    // The hook returned before any framework timeout could pass.
    expect(Date.now() - started).toBeLessThan(250);
    await settled();
    expect(seen.failures).toEqual([]);
    expect(seen.retired.toSorted()).toEqual([own.id, sibling.id].toSorted());
  });

  it("is quiet for a session that has ended already", async () => {
    const framework = fakeFramework({ ended: new Set([own.id, sibling.id]) });
    await retireWorkers([own, sibling], framework.to);
    await framework.hook({ taskId: own.id, attempt: 1 }, () =>
      retireWorkers([own], framework.to)
    );
    await settled();
    expect(seen.failures).toEqual([]);
    expect(seen.retired).toEqual([own.id, sibling.id, own.id]);
  });

  it("still logs a real failure, outside a hook and from a hook's own session", async () => {
    const framework = fakeFramework({ broken: new Set([own.id, sibling.id]) });
    await retireWorkers([sibling], framework.to);
    expect(seen.failures).toEqual(["task stop"]);
    await framework.hook({ taskId: own.id, attempt: 1 }, () =>
      retireWorkers([own], framework.to)
    );
    await settled();
    expect(seen.failures).toEqual(["task stop", "task stop"]);
    expect(seen.retired).toEqual([]);
  });

  it("still logs an end that never comes, for any session but the hook's own", async () => {
    const framework = fakeFramework({ timeoutMs: 100 });
    // Another worker's hook holds its own inbox; this one is not inside it.
    await framework.hook({ taskId: sibling.id, attempt: 2 }, async () => {
      await asWorkerSession({ taskId: own.id, attempt: 1 }, () =>
        retireWorkers([sibling], framework.to)
      );
    });
    expect(seen.failures).toEqual(["task stop"]);
  });
});
