/**
 * BW21: a tool's own spans land on the trace of the job or the turn it serves. eve runs each
 * tool inside a durable step started from its queue, in its own async context, so the trace a job's
 * claim entered never reached the worker's tools, and `traceSpan` dropped every `browser.step` and
 * `page.read` the browser worker wrote: none of 38,132 spans on the host carried a step's kind. The
 * registry's tool wrapper now puts each call in its session's trace. Through the real `traceSpan`,
 * the real wrapper and a real seeded tool id, with only the telemetry sink and the database faked.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SpanRecord } from "@core/ports/telemetry";
import { toolContextFor } from "@tests/helpers/tool-context";

const spans = vi.hoisted((): SpanRecord[] => []);

vi.mock("@compose/production", () => ({
  productionComposition: {
    telemetry: {
      span: (record: SpanRecord) => {
        spans.push(record);
      },
      metric: () => undefined,
      newTraceId: () => "f".repeat(32),
    },
    ledger: { record: () => Promise.resolve() },
  },
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/messaging", () => ({
  recordTurnProgress: () => Promise.resolve(),
}));

const { traceSpan } = await import("@agent/lib/messaging/trace");
const {
  callTraceOf,
  guardTallyNow,
  inCallTrace,
  noteGuardRead,
  rememberPopulation,
  toolSpanId,
  withTrace,
} = await import("@agent/lib/messaging/trace-scope");
const { wordedTool } = await import("@agent/lib/registry/define");

const jobTrace = "a".repeat(32);
const taskId = "11111111-1111-4111-8111-111111111111";

/** A browser worker's session under a job: its initiator is the job's worker (`taskWorkerAuth`). */
function inJob(callId = "call-1") {
  return toolContextFor({
    callId,
    parentSessionId: "worker-session",
    auth: {
      current: null,
      initiator: {
        authenticator: "task-worker",
        principalId: "better-auth:user-1",
        principalType: "user",
        attributes: {
          taskId,
          rootId: taskId,
          attempt: "1",
          market: "au",
          channel: "telegram",
          subjectHash: "s".repeat(64),
          traceId: jobTrace,
          grantedTools: "run_browser",
          kind: "browser",
        },
      },
    },
  });
}

function step() {
  traceSpan("browser.step", {
    startedAt: Date.now(),
    attributes: { port: "browser", step_kind: "click" },
  });
}

beforeEach(() => {
  spans.length = 0;
});

describe("a tool's own spans in a job (BW21)", () => {
  it("were dropped with no trace entered, as on the host before", () => {
    step();
    expect(spans).toEqual([]);
  });

  it("land on the job's trace, under the call's own span, however many awaits later", async () => {
    rememberPopulation(jobTrace, "founder");
    await inCallTrace(inJob(), async () => {
      await sleep(1);
      step();
    });
    expect(spans).toHaveLength(1);
    const [span] = spans;
    expect(span?.traceId).toBe(jobTrace);
    expect(span?.parentSpanId).toBe(toolSpanId("call-1"));
    expect(span?.attributes).toMatchObject({
      turn_key: `task:${taskId}`,
      tool_call_id: "call-1",
      population: "founder",
      step_kind: "click",
    });
  });

  it("land there from a tool defined through the registry, with no trace entered by anyone", async () => {
    const tool = wordedTool("tool/browser-snapshot", {
      inputSchema: { type: "object", properties: {} },
      execute: async () => {
        await sleep(1);
        step();
        return { done: true };
      },
    });
    await tool.execute({}, inJob("call-2"));
    expect(spans.map(({ traceId }) => traceId)).toEqual([jobTrace]);
    expect(spans[0]?.attributes.tool_call_id).toBe("call-2");
  });

  it("keep a trace already entered, as a tool our own code calls inside another's", () => {
    const outer = "b".repeat(32);
    withTrace({ traceId: outer }, () => {
      inCallTrace(inJob(), step);
    });
    expect(spans.map(({ traceId }) => traceId)).toEqual([outer]);
  });

  it("run as before, outside any, where the session says no trace", () => {
    const ran = vi.fn<() => string>(() => "done");
    expect(
      inCallTrace(
        toolContextFor({ auth: { current: null, initiator: null } }),
        ran
      )
    ).toBe("done");
    expect(callTraceOf(toolContextFor())).toBeUndefined();
    step();
    expect(spans).toEqual([]);
  });
});

describe("what the screen cost a call (BW22)", () => {
  it("is counted on that call alone, and nowhere outside one", async () => {
    noteGuardRead(5, 900);
    expect(guardTallyNow()).toEqual({ calls: 0, ms: 0 });
    const first = await inCallTrace(inJob("call-a"), async () => {
      noteGuardRead(3, 120);
      await sleep(1);
      noteGuardRead(1, 30);
      return guardTallyNow();
    });
    const second = inCallTrace(inJob("call-b"), () => guardTallyNow());
    expect(first).toEqual({ calls: 4, ms: 150 });
    expect(second).toEqual({ calls: 0, ms: 0 });
  });
});
