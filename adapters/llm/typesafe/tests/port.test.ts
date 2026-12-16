/** The adapter against a real local server speaking the vendor's wire format. */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import type { CallUsage, Ctl } from "@core/ports/common";
import { LlmUnavailableError } from "@core/ports/llm";
import type { DecideRequest, LlmPort } from "@core/ports/llm";
import { startFakeTypesafe } from "@tests/helpers/fake-typesafe";
import { LazyFormResponse } from "@tests/helpers/lazy-response";
import type { FakeTypesafe } from "@tests/helpers/fake-typesafe";
import { typesafeDefinition } from "../definition";
import { testQuestion } from "@tests/helpers/questions";

const model = "jev-1.14.0";
let fake: FakeTypesafe;
let port: LlmPort;
let usage: CallUsage[];

function ctl(): Ctl {
  return {
    market: "dev",
    signal: AbortSignal.timeout(5000),
    account: (one) => usage.push(one),
  };
}

const text = (role: "user" | "assistant", said: string) =>
  ({ role, content: [{ type: "text", text: said }] }) as const;

const request: DecideRequest = {
  route: "triage",
  input: [
    text("user", "hi"),
    text("assistant", "which city?"),
    text("user", "mumbai"),
    text("user", "tomorrow"),
  ],
  questions: [],
  oneJudgment: [
    testQuestion({
      id: "route_choice",
      kind: "choice",
      prompt: "What does it take?",
      options: [
        { value: "general_knowledge", description: "From memory." },
        { value: "many_steps", description: "Real work." },
      ],
    }),
    testQuestion({
      id: "waiting",
      kind: "predicate",
      prompt: "Is the user waiting?",
      whenTrue: "They asked something.",
      whenFalse: "They closed the exchange.",
    }),
    testQuestion({ id: "plain", kind: "predicate", prompt: "Is it plain?" }),
    testQuestion({
      id: "urgency",
      kind: "score",
      prompt: "How urgent?",
      levels: ["Can wait", "Today"],
    }),
  ],
};

beforeAll(async () => {
  fake = await startFakeTypesafe();
  port = typesafeDefinition.create({
    env: { TYPESAFE_API_KEY: "fake-typesafe-key" },
    fetch: fake.fetch,
    now: Date.now,
    routeFor: () => ({ model, firstOutputMs: 300 }),
  });
});

afterAll(async () => {
  await fake.close();
});

beforeEach(() => {
  fake.calls.length = 0;
  fake.rule(undefined);
  fake.outcomes([]);
  fake.answerAs(undefined);
  usage = [];
});

describe("the wire", () => {
  it("sends named state and typed questions, in their order and with their names", async () => {
    await port.decide(request, ctl());
    const [call] = fake.calls;
    expect(call?.body.model).toBe(model);
    expect(call?.headers.authorization).toBe("Bearer fake-typesafe-key");
    // What we last said ends what came before, and a burst is one latest message.
    expect(call?.body.state).toEqual({
      earlier_messages: [
        { from: "user", text: "hi" },
        { from: "assistant", text: "which city?" },
      ],
      latest_message: "mumbai\ntomorrow",
    });
    expect(Object.keys(call?.body.questions ?? {})).toEqual([
      "route_choice",
      "waiting",
      "plain",
      "urgency",
    ]);
    expect(call?.body.questions.route_choice).toEqual({
      type: "choice",
      instructions: "What does it take?",
      criteria: {
        general_knowledge: "From memory.",
        many_steps: "Real work.",
      },
    });
    expect(
      Object.keys(
        z
          .record(z.string(), z.unknown())
          .parse(call?.body.questions.route_choice?.criteria)
      )
    ).toEqual(["general_knowledge", "many_steps"]);
    expect(call?.body.questions.waiting).toEqual({
      type: "noul",
      instructions: "Is the user waiting?",
      criteria: {
        true: "They asked something.",
        false: "They closed the exchange.",
      },
    });
    expect(call?.body.questions.plain).toEqual({
      type: "noul",
      instructions: "Is it plain?",
    });
    expect(call?.body.questions.urgency).toEqual({
      type: "score",
      instructions: "How urgent?",
      criteria: ["Can wait", "Today"],
    });
  });

  it("leaves out what there is none of, because an empty list can be read as a signal", async () => {
    await port.decide({ ...request, input: [text("user", "hi")] }, ctl());
    expect(fake.calls[0]?.body.state).toEqual({ latest_message: "hi" });
  });

  it("reads each kind of answer as neutral answers, and says what it took and who answered", async () => {
    fake.rule((id) =>
      id === "waiting" ? 0.81 : id === "route_choice" ? "many_steps" : undefined
    );
    const result = await port.decide(request, ctl());
    expect(result.asked).toBe("one_judgment");
    expect(result.model).toBe(model);
    expect(result.answers.find(({ id }) => id === "waiting")).toEqual({
      id: "waiting",
      value: true,
      probability: 0.81,
    });
    const route = result.answers.find(({ id }) => id === "route_choice");
    expect(route?.value).toBe("many_steps");
    expect(route?.options?.many_steps).toBeCloseTo(0.9);
    expect(result.answers.find(({ id }) => id === "urgency")?.score).toBe(0);
  });

  it("sends a picture as a file part, on the header it needs", async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
    await port.decide(
      {
        ...request,
        input: [
          text("assistant", "hello"),
          {
            role: "user",
            content: [
              { type: "text", text: "look at this" },
              { type: "image", mediaType: "image/jpeg", bytes },
            ],
          },
        ],
      },
      ctl()
    );
    const [call] = fake.calls;
    expect(call?.headers["typesafe-danger-zone-images"]).toBe("true");
    expect(call?.body.state).toEqual({
      earlier_messages: [{ from: "assistant", text: "hello" }],
      caption: "look at this",
      picture: "picture-1",
    });
    expect(call?.body.assets).toEqual({
      "picture-1": { type: "image", part: "picture" },
    });
    expect([...(call?.files.picture ?? [])]).toEqual([...bytes]);
  });

  // A built server's host puts a Response of its own on globalThis (Nitro's, since Eve rc.3),
  // whose headers name a form's boundary only once its body has been read (decision HX13).
  it("sends a picture with its boundary from a built server too, where the type is known only once the body is", async () => {
    vi.stubGlobal("Response", LazyFormResponse);
    try {
      await port.decide(
        {
          ...request,
          input: [
            {
              role: "user",
              content: [
                { type: "text", text: "look at this" },
                {
                  type: "image",
                  mediaType: "image/jpeg",
                  bytes: new Uint8Array([0xff, 0xd8, 0xff]),
                },
              ],
            },
          ],
        },
        ctl()
      );
    } finally {
      vi.unstubAllGlobals();
    }
    expect([...(fake.calls[0]?.files.picture ?? [])]).toEqual([
      0xff, 0xd8, 0xff,
    ]);
  });

  it("does not take a note that a picture came with no words for a caption", async () => {
    await port.decide(
      {
        ...request,
        input: [
          {
            role: "user",
            content: [
              { type: "text", text: "[a photo, no words]" },
              {
                type: "image",
                mediaType: "image/png",
                bytes: new Uint8Array([1]),
              },
            ],
          },
        ],
      },
      ctl()
    );
    expect(fake.calls[0]?.body.state).toEqual({ picture: "picture-1" });
  });

  it("refuses to send a question not written for it, and spends nothing finding out", async () => {
    await expect(
      port.decide({ ...request, oneJudgment: undefined }, ctl())
    ).rejects.toMatchObject({ code: "adapter.unsupported", retryable: true });
    expect(fake.calls).toEqual([]);
  });
});

describe("what a call costs", () => {
  it("reports what the vendor said, on the model it said", async () => {
    await port.decide(request, ctl());
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({
      kind: "model",
      state: "finished",
      model,
      route: "triage",
      outputTokens: 12,
    });
    const cost = typesafeDefinition.pricing?.({
      kind: "model",
      state: "finished",
      inputTokens: 1_000_000,
    });
    expect(cost).toBe(42_000);
    // The ledger holds whole millionths, and a fraction would lose the row.
    const small = typesafeDefinition.pricing?.({
      kind: "model",
      state: "finished",
      inputTokens: 2155,
    });
    expect(small).toBe(91);
  });

  it("reports a call that got nothing back as an unknown, never as nothing", async () => {
    fake.outcomes([{ hangMs: 2000 }]);
    await expect(port.decide(request, ctl())).rejects.toBeInstanceOf(
      LlmUnavailableError
    );
    expect(usage[0]).toMatchObject({
      state: "abandoned",
      reason: "no_response",
    });
  });
});

describe("a failed call is an error, and never a no", () => {
  it.each([
    [429, "rate_limited", "llm.unavailable", true],
    [529, "overloaded", "llm.unavailable", true],
    [500, "overloaded", "llm.unavailable", true],
    [422, "request_refused", "llm.unavailable", true],
    [401, "auth", "llm.billing", true],
    [402, "billing", "llm.billing", true],
  ] as const)(
    "%i is %s, and the next on the chain gets it",
    async (status, reason, code, retryable) => {
      fake.outcomes([{ status }]);
      await expect(port.decide(request, ctl())).rejects.toMatchObject({
        reason,
        code,
        retryable,
      });
    }
  );

  it("reads a rate limit that says the credit has gone as what it is", async () => {
    fake.outcomes([
      { status: 429, body: { detail: "Insufficient credit on this account." } },
    ]);
    await expect(port.decide(request, ctl())).rejects.toMatchObject({
      code: "llm.billing",
    });
  });

  it("moves on from a hung call at the route's limit", async () => {
    fake.outcomes([{ hangMs: 2000 }]);
    const started = Date.now();
    await expect(port.decide(request, ctl())).rejects.toMatchObject({
      reason: "no_response",
    });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("does not trust an answer from a model nobody asked for", async () => {
    fake.answerAs("jev-1.15.0");
    await expect(port.decide(request, ctl())).rejects.toMatchObject({
      reason: "model_mismatch",
      retryable: true,
    });
  });

  it("calls a refused picture what it is, so another vendor can look", async () => {
    fake.outcomes([
      { status: 400, body: { detail: "Invalid image dimensions" } },
    ]);
    await expect(
      port.decide(
        {
          ...request,
          input: [
            {
              role: "user",
              content: [
                {
                  type: "image",
                  mediaType: "image/jpeg",
                  bytes: new Uint8Array([1]),
                },
              ],
            },
          ],
        },
        ctl()
      )
    ).rejects.toMatchObject({ reason: "image_refused", retryable: true });
  });
});

describe("what it cannot do", () => {
  it("writes nothing and drives no turn, and the next on the chain gets those", async () => {
    await expect(
      port.complete({ route: "reply", messages: [] }, ctl())
    ).rejects.toMatchObject({ code: "adapter.unsupported", retryable: true });
    await expect(
      port.runtimeModel({ route: "reply" }, ctl())
    ).rejects.toMatchObject({ code: "adapter.unsupported", retryable: true });
  });

  it("is on the books as answering quick questions only", () => {
    expect(typesafeDefinition.decideOnly).toBe(true);
    expect(typesafeDefinition.requiredEnv).toEqual(["TYPESAFE_API_KEY"]);
  });

  it("keeps its standard terms' open retention, states zero retention as offered and not active, and declares the open-retention exception, beside what its master agreement allows", () => {
    const { retention, training, namedExceptions, evidence } =
      typesafeDefinition.handling;
    expect(retention.defaultContentDays).toBe("no-fixed-limit");
    expect(retention.metadataDays).toBe("unknown");
    const { contractRef, carveOuts, ...zdr } = retention.zdr;
    expect(zdr).toEqual({ available: true, activeForUs: false });
    // No agreement is recorded: a deployment that has one in writing records it here.
    expect(contractRef).toBeUndefined();
    // The master agreement's own uses, as its first-party row reads them, stand beside it.
    const agreement = evidence.find(
      ({ url }) => url === "https://typesafe.ai/legal/mca"
    );
    expect(agreement?.claim).toContain(
      "in perpetuity for telemetry, abuse monitoring and legal compliance"
    );
    expect(carveOuts).toEqual([
      "customer data its master agreement lets it use in perpetuity for telemetry, abuse monitoring and legal compliance",
    ]);
    expect(namedExceptions.map(({ id }) => id)).toEqual(["open-retention"]);
    // Every piece of evidence is the vendor's own published page: none rests on anyone's word.
    expect(evidence.map(({ sourceType }) => sourceType)).not.toContain("U");
    expect(training.usesContentByDefault).toBe(false);
    expect(typesafeDefinition.handling.processing.geo).toBe("US");
  });
});
