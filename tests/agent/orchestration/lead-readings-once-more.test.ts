/**
 * C7 (the outside review of 7 December, Part C): a job's lead readings dropped a plan's step, an
 * advice line or a reason when one of our own timers ran out. The decision layer's question past
 * `leadQuestionMs`, or a screen read past its own deadline, cut what it guarded at once. Now an
 * unanswered question or an unread screen read is asked once more, with a fresh deadline, before
 * anything is cut; a second miss still cuts it (fail closed), and a hold is never read again. The
 * late answers are stood in for by a decision layer that fails and a screen that comes back
 * unread, never by a real wait. Made-up plans.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { lineKey } from "@core/orchestration/pick";
import type { DecideRequest, DecideResult } from "@core/ports/llm";
import type { WorkerReport } from "@core/orchestration/report";
import type { TaskRow } from "@db/services/tasks";

interface State {
  asked: DecideRequest[];
  /** How many of the next decision calls fail, as a late answer does. */
  failNext: number;
  /** Words whose next screen reads come back unread, as many reads as the count says. */
  unread: Map<string, number>;
  held: ReadonlySet<string>;
  /** Every text the screen was handed, in order. */
  screened: string[];
}
const state = vi.hoisted((): State => ({
  asked: [],
  failNext: 0,
  unread: new Map(),
  held: new Set(),
  screened: [],
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    telemetry: { metric: () => undefined },
    stackFor: () => ({
      contentScreen: {},
      llm: {
        decide: async (request: DecideRequest): Promise<DecideResult> => {
          state.asked.push(request);
          if (state.failNext > 0) {
            state.failNext -= 1;
            throw new Error("The question's limit passed.");
          }
          return {
            // A clear yes to every question: only whether it was asked decides what is said.
            answers: request.questions.map(({ id }) => ({
              id,
              value: true,
              probability: 0.95,
            })),
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          };
        },
      },
    }),
  },
}));
vi.mock("@agent/lib/messaging/screen", async () =>
  (await import("@tests/helpers/background-screen")).backgroundScreen({
    held: (text) => [...state.held].some((words) => text.includes(words)),
    seen: (text) => {
      state.screened.push(text);
    },
    unread: (text) => {
      const left = state.unread.get(text) ?? 0;
      if (left === 0) return false;
      state.unread.set(text, left - 1);
      return true;
    },
  })
);
vi.mock("@agent/lib/registry/turn", () => ({
  turnPrompts: async () => seedPrompts,
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: () => undefined,
}));

const { adviceReading, lineReading } =
  await import("@agent/lib/orchestration/lead-readings");

beforeEach(() => {
  state.asked = [];
  state.failNext = 0;
  state.unread = new Map();
  state.held = new Set();
  state.screened = [];
});

function taskOf(): TaskRow {
  // SAFETY: only the fields the readings read are set; the rest are never read here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial row for a reading.
  return {
    id: "t1",
    market: "dev",
    channel: "telegram",
    subjectHash: "feedfacefeedface",
    traceId: "e".repeat(32),
    request: "give me one plan for our first closed beta users",
  } as TaskRow;
}

const facts = [
  "64% of early teams found their first ten testers on their own waitlist.",
];
const step =
  "Email every person on the waitlist yourself, asking ten of them for a call.";

describe("a plan's step is not cut because one question was late (C7)", () => {
  it("asks the line question once more where its first answer was late, and says the step on its yes", async () => {
    state.failNext = 1;
    const yes = await lineReading(taskOf(), [{ line: step, facts }]);
    // Failed before: the late first answer cut the step, asked once.
    expect(state.asked).toHaveLength(2);
    expect(yes.has(lineKey(step, facts))).toBe(true);
  });

  it("still cuts it where the second ask is late too (fail closed)", async () => {
    state.failNext = 2;
    const yes = await lineReading(taskOf(), [{ line: step, facts }]);
    expect(state.asked).toHaveLength(2);
    expect(yes.size).toBe(0);
  });

  it("reads the step once more where the screen's first read came back unread, and asks about it", async () => {
    state.unread.set(step, 1);
    const yes = await lineReading(taskOf(), [{ line: step, facts }]);
    // Failed before: unread once, it was never asked about, so never said.
    expect(state.screened.filter((text) => text === step)).toHaveLength(2);
    expect(yes.has(lineKey(step, facts))).toBe(true);
  });

  it("never reads a step the screen held a second time", async () => {
    state.held = new Set([step]);
    const yes = await lineReading(taskOf(), [{ line: step, facts }]);
    expect(state.screened.filter((text) => text === step)).toHaveLength(1);
    expect(yes.size).toBe(0);
  });
});

describe("an advice line is not answered from its facts alone because one read was late (C7)", () => {
  const asked = "How should we reach our first ten testers?";
  const report: WorkerReport = {
    claims: [],
    could_not_check: [],
    parts: [{ asked, answer: step, rests_on: [], advice: true }],
  };

  it("reads a part whose first screen read came back unread once more, and asks about it", async () => {
    state.unread.set(asked, 1);
    const read = await adviceReading(taskOf(), report);
    // Failed before: the unread part was dropped from the question, so it read as no advice.
    expect(read).toEqual(new Set([0]));
  });

  it("asks the advice question once more where its first answer was late", async () => {
    state.failNext = 1;
    const read = await adviceReading(taskOf(), report);
    expect(state.asked).toHaveLength(2);
    expect(read).toEqual(new Set([0]));
  });
});
