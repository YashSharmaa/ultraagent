/**
 * The online step check inside a tool's approval (VR item 3; decisions STC4, WVR1 to WVR4). Where
 * nothing else asks, a costly step that reaches beyond the person goes unasked only on Jev's
 * positive reading; a loop or a repeat of a call that just failed or was turned down asks with no
 * model call; no reading asks; and the check runs at `internal` alone. Real SQL for the turn's
 * words and tags, a fake decision model, made-up people only.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { JsonObject } from "@core/control-plane/types";
import type { DecideRequest, DecideResult, LlmPort } from "@core/ports/llm";
import type { MetricLabels } from "@core/ports/telemetry";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
  turnTagsInContext,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";

const client = new PGlite();
const database = drizzle(client);

interface Wiring {
  database?: typeof database;
  status: string;
  answer: (request: DecideRequest) => DecideResult["answers"][number] | "throw";
  asked: DecideRequest[];
  metrics: { name: string; labels: MetricLabels }[];
}
const wiring = vi.hoisted((): Wiring => ({
  status: "internal",
  answer: () => "throw",
  asked: [],
  metrics: [],
}));

vi.mock("@db", () => ({
  get db() {
    return wiring.database;
  },
}));

vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  traceMetric: (name: string, _value: number, labels: MetricLabels) => {
    wiring.metrics.push({ name, labels });
  },
  auditLater: () => undefined,
  logFailure: () => undefined,
}));

vi.mock("@compose/production", () => {
  const llm: LlmPort = {
    decide: (asked) => {
      wiring.asked.push(asked);
      const one = wiring.answer(asked);
      if (one === "throw") return Promise.reject(new Error("down"));
      return Promise.resolve({
        answers: [one],
        usage: { inputTokens: 600, cachedInputTokens: 0, outputTokens: 0 },
        model: "jev-test",
      });
    },
    complete: () => Promise.reject(new Error("not used")),
    runtimeModel: () => Promise.reject(new Error("not used")),
  };
  return {
    productionComposition: {
      // The real registry on its deployed seeds: questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: {
        effective: () =>
          Promise.resolve({
            plane: { markets: { dev: { status: wiring.status } } },
          }),
      },
      stackFor: () => ({ llm }),
    },
  };
});

const { slotApproval } = await import("@agent/lib/messaging/taint");
const { noteTurnCalls } = await import("@agent/lib/steps/online");

/** One settled call of the same tool with the same input. */
const sameUpdate = (callId: string) => ({
  callId,
  name: "trips-update",
  kind: "tool",
  input: { trip: "t-1" },
  output: { ok: true },
  state: "completed",
});

const proceeds = {
  id: "next_step",
  value: "proceed",
  options: { proceed: 0.92, ask_first: 0.06, wrong: 0.02 },
};
const unsure = {
  id: "next_step",
  value: "ask_first",
  options: { proceed: 0.4, ask_first: 0.5, wrong: 0.1 },
};

let conversationId = "";
let people = 0;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  wiring.database = database;
});
afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  wiring.status = "internal";
  wiring.answer = () => "throw";
  wiring.asked = [];
  wiring.metrics = [];
  people += 1;
  const externalId = `steps-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
});

async function aTurn(body: string) {
  const turnKey = `turn-${String(people)}`;
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `${turnKey}-event`,
    providerMessageId: `${turnKey}-message`,
    body,
  });
  await claimBurst(database, {
    conversationId,
    throughId: stored.id,
    claimKey: turnKey,
  });
  await openConversationTurn(database, {
    turnKey,
    conversationId,
    market: "dev",
    stages: {},
    tags: {},
  });
  return {
    turnKey,
    auth: {
      current: messagingAuth({
        userId: "u",
        channel: "simulator",
        conversationId,
        conversation: { channel: "simulator", conversationId: "thread" },
        market: "dev",
        route: "tools",
        turnKey,
        inboundId: 1n,
        subjectHash: "abcdefabcdefabcd",
      }),
      initiator: null,
    },
  };
}

interface UpdateInput {
  readonly trip: string;
  readonly say?: string | undefined;
}

const updating = slotApproval<UpdateInput>("trips-update", {
  ask: () => "Update the trip?",
  reach: (input) => (input.say === "me" ? "back_to_them" : "anywhere"),
});

function request(
  auth: Awaited<ReturnType<typeof aTurn>>["auth"],
  toolInput: UpdateInput,
  callId = "call-now"
) {
  // SAFETY: the policy reads `session.auth`, `toolInput` and `callId`, and nothing else of it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
  return updating.request({ session: { auth }, toolInput, callId } as never);
}

async function heldTag(callId: string) {
  const rows = await turnTagsInContext(database, conversationId);
  return rows.map(({ tags }) => tags[`held:${callId}`]).find(Boolean);
}

describe("the online step check in a tool's approval", () => {
  it("lets a costly step go unasked on a positive reading, read against their words", async () => {
    const { auth } = await aTurn("move my lisbon trip to the 14th");
    wiring.answer = () => proceeds;
    expect(await request(auth, { trip: "t-1" })).toBe("not-applicable");
    expect(wiring.asked).toHaveLength(1);
    expect(wiring.asked[0]?.route).toBe("judge");
    expect(wiring.asked[0]?.questions.map((one) => one.id)).toEqual([
      "next_step",
    ]);
    expect(JSON.stringify(wiring.asked[0]?.input)).toContain(
      "move my lisbon trip"
    );
    expect(wiring.metrics).toContainEqual({
      name: "steps.check",
      labels: { market: "dev", outcome: "proceed", kind: "reading_proceeds" },
    });
  });

  it("asks on an unsure reading, and notes why on the turn by its code", async () => {
    const { auth } = await aTurn("move my lisbon trip");
    wiring.answer = () => unsure;
    expect(await request(auth, { trip: "t-1" }, "call-unsure")).toBe(
      "user-approval"
    );
    expect(await heldTag("call-unsure")).toBe("steps.step_reading_unsure");
  });

  it("asks when no reading comes back (fail closed)", async () => {
    const { auth } = await aTurn("move my lisbon trip");
    wiring.answer = () => "throw";
    expect(await request(auth, { trip: "t-1" })).toBe("user-approval");
  });

  it("asks a third identical call with no model call (a loop)", async () => {
    const { auth, turnKey } = await aTurn("move my lisbon trip");
    wiring.answer = () => proceeds;
    noteTurnCalls(turnKey, [sameUpdate("a"), sameUpdate("b")]);
    expect(await request(auth, { trip: "t-1" })).toBe("user-approval");
    expect(wiring.asked).toHaveLength(0);
    expect(wiring.metrics).toContainEqual({
      name: "steps.check",
      labels: { market: "dev", outcome: "stop", kind: "loop" },
    });
  });

  it("asks the same call straight after they turned it down, with no model call", async () => {
    const { auth, turnKey } = await aTurn("move my lisbon trip");
    wiring.answer = () => proceeds;
    noteTurnCalls(turnKey, [
      {
        callId: "a",
        name: "trips-update",
        kind: "tool",
        input: { trip: "t-1" },
        state: "rejected",
      },
    ]);
    expect(await request(auth, { trip: "t-1" })).toBe("user-approval");
    expect(wiring.asked).toHaveLength(0);
  });

  it("does not run outside `internal`, nor on a step that only comes back to them", async () => {
    const { auth } = await aTurn("move my lisbon trip");
    wiring.answer = () => unsure;
    wiring.status = "live";
    expect(await request(auth, { trip: "t-1" })).toBe("not-applicable");
    wiring.status = "internal";
    expect(await request(auth, { trip: "t-1", say: "me" })).toBe(
      "not-applicable"
    );
    expect(wiring.asked).toHaveLength(0);
  });
});

/** The create tool's own gate, asked as the framework asks it (RV-2). */
async function createAsked(
  auth: Awaited<ReturnType<typeof aTurn>>["auth"],
  toolInput: JsonObject
) {
  const { createSchedule } = await import("@agent/tools/schedules");
  const { approval } = createSchedule;
  if (approval === undefined || !("request" in approval)) {
    throw new Error("No gate on this tool.");
  }
  // SAFETY: the gate reads the session's auth, the input and the call's id, and nothing else.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
  return approval.request({
    session: { auth },
    toolInput,
    callId: "c",
  } as never);
}

describe("a routine that only looks something up and reports back (RV-2)", () => {
  /** Every weekday at 09:00 in India, as acceptance test 10 asks for one. */
  const weekdays = {
    kind: "calendar",
    frequency: "weekdays",
    localTime: "09:00",
    timezone: "Asia/Kolkata",
  };
  const rateWatch =
    "Every weekday, check the current USD to INR exchange rate and tell them if it moved more than 0.5%.";

  it("sets with no question on a session that has read nothing: it only comes back to them", async () => {
    const { auth } = await aTurn(
      "every weekday at 9 check the usd to inr rate and tell me if it moves more than half a percent"
    );
    wiring.answer = () => unsure;
    expect(
      await createAsked(auth, {
        prompt: rateWatch,
        timing: weekdays,
        onlyLooksUp: true,
      })
    ).toBe("not-applicable");
    expect(wiring.asked).toHaveLength(0);
  });

  it("a routine that does work later still has its step read, and asks on an unsure reading", async () => {
    const { auth } = await aTurn(
      "every weekday at 9 check the usd to inr rate and tell me if it moves"
    );
    wiring.answer = () => unsure;
    expect(
      await createAsked(auth, { prompt: rateWatch, timing: weekdays })
    ).toBe("user-approval");
    expect(wiring.asked).toHaveLength(1);
  });
});
