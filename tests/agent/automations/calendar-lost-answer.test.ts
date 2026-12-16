/**
 * An automation's "put it on my calendar" step whose answer was lost (ONP10): the event may be on
 * their calendar already, so the step never says nothing changed there. It waits on their tap again,
 * as a failure's does, so only their own [Add it] adds it and nothing of ours does by itself. A clear
 * refusal keeps today's line. Made-up run and title.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { PortError } from "@core/ports/common";
import type { db } from "@db";
import type { AutomationRunRow } from "@db/services/automations";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface World {
  /** What the calendar's create fails with. */
  failure: Error | undefined;
  creates: number;
  /** The run step's own state, as `settleRunStep` moves it. */
  step: "asked" | "done" | "declined";
}
const world = vi.hoisted((): World => ({
  failure: undefined,
  creates: 0,
  step: "asked",
}));

vi.mock("@agent/lib/work/mailbox", () => ({
  workMailboxOf: () => Promise.resolve("google"),
}));
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  onConnectedAccount: <T>(input: {
    readonly execute: (
      gated: {
        readonly calendar: { createEvent: () => Promise<{ id: string }> };
      },
      access: { readonly accessToken: string },
      ctl: { readonly market: string; readonly signal: AbortSignal }
    ) => Promise<T>;
  }) =>
    input.execute(
      {
        calendar: {
          createEvent: () => {
            world.creates += 1;
            return world.failure === undefined
              ? Promise.resolve({ id: "made-1" })
              : Promise.reject(world.failure);
          },
        },
      },
      { accessToken: "t" },
      { market: "us", signal: new AbortController().signal }
    ),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    ledger: { require: () => Promise.resolve() },
    stackFor: () => ({}),
    telemetry: {
      newTraceId: () => "c".repeat(32),
      metric: () => undefined,
      span: () => undefined,
    },
  },
}));
vi.mock("@db/services/automations", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readAutomation: () =>
    Promise.resolve({
      id: "auto-1",
      userId: "user-1",
      market: "us",
      label: "Weekend fares",
    }),
  settleRunStep: (
    _db: typeof db,
    input: { from: World["step"]; to: World["step"] }
  ) => {
    if (world.step !== input.from) return Promise.resolve(false);
    world.step = input.to;
    return Promise.resolve(true);
  },
}));

const { answerRunStep } = await import("@agent/lib/automations/commit");

afterEach(() => {
  world.failure = undefined;
  world.creates = 0;
  world.step = "asked";
});

const run: AutomationRunRow = {
  id: "run-1",
  automationId: "auto-1",
  conversationId: "conv-1",
  n: 1,
  trigger: "schedule",
  outcome: "offered",
  line: "A fare under your line",
  offerId: null,
  messageKey: null,
  step: {
    kind: "calendar",
    title: "Flight to Goa",
    day: "2026-11-28",
    departs: "07:40",
    zone: "Asia/Kolkata",
  },
  stepState: "asked",
  at: new Date("2026-11-16T09:00:00Z"),
};

const tapAddIt = () =>
  answerRunStep({
    run,
    yes: true,
    subject: "a".repeat(32),
    channel: "telegram",
  });

describe("an automation's calendar step whose answer was lost (ONP10)", () => {
  it("says it may be there already, waits on their tap again, and adds it only on that tap", async () => {
    world.failure = new PortError("connector.outcome_unknown", "Lost.", {
      retryable: true,
    });
    const said = await tapAddIt();
    expect(said).toBe(
      "I couldn't tell whether Flight to Goa went on your calendar, so it may be there already. Check your calendar first: I won't add it again unless you tap Add it."
    );
    expect(world.creates).toBe(1);
    expect(world.step).toBe("asked");
    world.failure = undefined;
    await tapAddIt();
    expect(world.creates).toBe(2);
    expect(world.step).toBe("done");
  });

  it("a refusal keeps today's line", async () => {
    world.failure = new PortError("connector.bad_request", "Refused.");
    const said = await tapAddIt();
    expect(said).toBe(
      "That didn't go on your calendar, and nothing changed there. Want me to try again?"
    );
    expect(world.step).toBe("asked");
  });
});
