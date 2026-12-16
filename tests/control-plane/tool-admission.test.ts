/**
 * Every way a tool call can leave the route model, each on its own path through it: held back
 * while a route waits, read later off the stream, or in a whole answer, and from a first try or
 * a re-run with tools on. On every one the call is admitted before the framework can see it, and
 * a refusal stops it, because that is where "no row, no action" is kept. What the row holds and
 * the real gate are in `tests/audit/observability.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { AuditEventInput } from "@core/audit/events";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { OverrideEntry } from "@core/control-plane/overrides";
import { llmRouteSpecSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import { defineAdapter } from "@core/ports/common";
import type { AdapterFor, AnyAdapterDefinition } from "@core/ports/catalog";
import { workSentinel } from "@core/ports/llm";
import type { RuntimeModelRequest } from "@core/ports/llm";
import { createRouteModel } from "@core/ports/llm-route/model";
import { readAbilities } from "@core/turn/abilities";
import type { RoutePart, RouteRuntime } from "@core/ports/llm-route/model";
import { readEverySignoff } from "@tests/helpers/compliance";
import { testHandling } from "@tests/helpers/control-plane";

const usage = {
  inputTokens: { total: 1 },
  outputTokens: { total: 1 },
};

const finish = (unified = "tool-calls") => ({
  type: "finish",
  finishReason: { unified },
  usage,
});

const words = (text: string) => [
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: text },
  { type: "text-end", id: "t" },
];

const call = {
  type: "tool-call",
  toolCallId: "c1",
  toolName: "send",
  input: "{}",
};

const announced = [
  { type: "tool-input-start", id: "c1", toolName: "send" },
  { type: "tool-input-end", id: "c1" },
  call,
];

function streamOf(parts: readonly object[]) {
  return new ReadableStream<RoutePart>({
    start(controller) {
      for (const part of parts) {
        // SAFETY: each is a part in the shape a vendor adapter hands over.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Fixtures in the wire's shape.
        controller.enqueue(part as RoutePart);
      }
      controller.close();
    },
  });
}

interface Script {
  /** One for each time the route opens a stream, in order. */
  readonly streams?: readonly (readonly object[])[];
  /** One for each time the route asks for a whole answer, in order. */
  readonly answers?: readonly (readonly object[])[];
  readonly toolChoice?: "none" | undefined;
  readonly admit: (call: {
    readonly toolName: string;
    readonly toolCallId: string;
  }) => Promise<void>;
}

function modelFor(script: Script) {
  const streams = [...(script.streams ?? [])];
  const answers = [...(script.answers ?? [])];
  const inner = {
    specificationVersion: "v3",
    provider: "fake",
    modelId: "fake",
    supportedUrls: {},
    doStream: () =>
      Promise.resolve({ stream: streamOf(streams.shift() ?? []) }),
    doGenerate: () =>
      Promise.resolve({
        content: answers.shift() ?? [],
        finishReason: { unified: "stop" },
        usage,
      }),
  };
  const spec = llmRouteSpecSchema.parse({
    model: "fake",
    toolChoice: script.toolChoice,
  });
  const runtime: RouteRuntime = {
    vendor: {
      // SAFETY: a fake vendor at the route's edge, answering with what the test says.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- One fake vendor's model.
      open: () => inner as never,
      prepare: ({ call: prepared }) => ({ call: prepared, degraded: [] }),
      bindingOptions: () => ({}),
    },
    market: "us",
    spec,
    // The registry's words for the route's own notes (registry batch 6, PRG190).
    words: seedPrompts,
    toolsSpec: () => llmRouteSpecSchema.parse({ model: "fake" }),
    now: Date.now,
    admitToolCall: script.admit,
  };
  return createRouteModel(runtime);
}

async function partsOf(stream: ReadableStream<RoutePart>) {
  const parts: RoutePart[] = [];
  const reader = stream.getReader();
  /* oxlint-disable eslint/no-await-in-loop -- A stream is read one part at a time. */
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return parts;
    parts.push(value);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

const refusing = () => Promise.reject(new Error("No row."));

const offered = {
  prompt: [],
  tools: [{ type: "function", name: "send" }],
};

const streamedPaths: readonly (readonly [
  string,
  Pick<Script, "streams" | "toolChoice">,
])[] = [
  [
    "with nothing before it, so it is held at the start",
    { streams: [[call, finish()]] },
  ],
  [
    "off the stream, after its name was announced",
    { streams: [[...announced, finish()]] },
  ],
  [
    "off the stream, after words had started",
    {
      streams: [[...words("Let me do that for you."), ...announced, finish()]],
    },
  ],
  [
    "in a re-run, after the first try said it needs tools",
    {
      streams: [
        [...words(workSentinel), finish("stop")],
        [call, finish()],
      ],
    },
  ],
];

describe("a tool call that came", () => {
  describe.each(streamedPaths)("%s", (_path, script) => {
    it("is admitted before the framework can see it", async () => {
      const seen: string[] = [];
      const admit = vi.fn<Script["admit"]>((asked) => {
        seen.push(`admitted ${asked.toolName} ${asked.toolCallId}`);
        return Promise.resolve();
      });
      const { stream } = await modelFor({ ...script, admit }).doStream(offered);
      for (const part of await partsOf(stream)) {
        if (part.type === "tool-call") seen.push("reached the framework");
      }
      expect(seen).toEqual(["admitted send c1", "reached the framework"]);
    });

    it("goes no further when it is refused", async () => {
      const { stream } = await modelFor({
        ...script,
        admit: refusing,
      }).doStream(offered);
      const parts = await partsOf(stream);
      expect(parts.map(({ type }) => type)).not.toContain("tool-call");
      expect(parts.map(({ type }) => type)).toContain("error");
    });
  });
});

const wholeAnswers: readonly (readonly [
  string,
  readonly (readonly object[])[],
])[] = [
  ["a first answer", [[call]]],
  [
    "a re-run, after the first answer said it needs tools",
    [[{ type: "text", text: workSentinel }], [call]],
  ],
];

describe("a tool call in", () => {
  describe.each(wholeAnswers)("%s", (_path, answers) => {
    it("is admitted before it is handed back", async () => {
      const admit = vi.fn<Script["admit"]>(() => Promise.resolve());
      const result = await modelFor({ answers, admit }).doGenerate(offered);
      expect(admit).toHaveBeenCalledTimes(1);
      expect(admit).toHaveBeenCalledWith({
        toolName: "send",
        toolCallId: "c1",
      });
      expect(result.content.map(({ type }) => type)).toContain("tool-call");
    });

    it("is not handed back when it is refused", async () => {
      await expect(
        modelFor({ answers, admit: refusing }).doGenerate(offered)
      ).rejects.toThrow("No row.");
    });
  });
});

describe("a route with its tools off", () => {
  const admit = vi.fn<Script["admit"]>(() => Promise.resolve());

  it.each([
    ["announced first", [...announced, finish()]],
    ["with nothing before it", [call, finish()]],
    ["after words", [...words("Calling someone now."), ...announced, finish()]],
  ])(
    "sends no tool call on, %s, whatever a vendor does",
    async (_how, parts) => {
      admit.mockClear();
      const { stream } = await modelFor({
        streams: [parts],
        toolChoice: "none",
        admit,
      }).doStream(offered);
      const types = (await partsOf(stream)).map(({ type }) => type);
      expect(types).not.toContain("tool-call");
      expect(types).toContain("error");
      expect(admit).not.toHaveBeenCalled();
    }
  );

  it("hands none back from a whole answer", async () => {
    admit.mockClear();
    await expect(
      modelFor({
        answers: [[call]],
        toolChoice: "none",
        admit,
      }).doGenerate(offered)
    ).rejects.toThrow("tool_call_with_tools_off");
    expect(admit).not.toHaveBeenCalled();
  });

  // What a crisis pause asks for, on every stack, since it is what makes that stand.
  it("is what the route for a crisis pause is, on every stack that can serve one", () => {
    const open = Object.entries(controlPlane.stacks).flatMap(([id, stack]) =>
      Object.entries(stack.llm.routes).flatMap(([vendor, routes]) =>
        routes.reply.toolChoice === "none" ? [] : [`${id}/${vendor}`]
      )
    );
    expect(open).toEqual([]);
  });
});

describe("what a vendor ran for itself", () => {
  it("has already run, so it has nothing to admit", async () => {
    const admit = vi.fn<Script["admit"]>(() => Promise.resolve());
    const { stream } = await modelFor({
      streams: [[{ ...call, providerExecuted: true }, finish()]],
      admit,
    }).doStream(offered);
    await partsOf(stream);
    expect(admit).not.toHaveBeenCalled();
  });
});

const notUsedHere = () => Promise.reject(new Error("Not used here."));

/**
 * The real gate. With a rule tightened to "ask first" (AF5), only an irreversible tool has a
 * question of its own, so any other tool the rule now covers comes off the request and is refused
 * by name if a model calls it anyway; an irreversible one is still admitted with its intent row.
 * Meeting notes stay on the request with any of their three providers on (AF13).
 */
describe("the real gate", () => {
  const route = { model: "test-model", contextWindowTokens: 1_000_000 };
  const table = Object.fromEntries(
    [
      "triage",
      "reply",
      "coordinator",
      "deep",
      "browserWorker",
      "vision",
      "transcribe",
      "compaction",
      "memory",
      "judge",
    ].map((name) => [name, route])
  );
  const seen: RuntimeModelRequest[] = [];
  const llm: AdapterFor<"llm"> = defineAdapter({
    handling: testHandling("test-llm", "llm"),
    create: () => ({
      decide: () => Promise.reject(new Error("Not used here.")),
      complete: () => Promise.reject(new Error("Not used here.")),
      runtimeModel(request) {
        seen.push(request);
        return Promise.resolve({
          // SAFETY: never driven here; only the gates the request carries are.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle nobody drives.
          model: {} as never,
          modelContextWindowTokens: 1_000_000,
          reasoning: "none",
          modelOptions: {},
        });
      },
    }),
  });
  // gmail-send's port needs something behind it, or the gate drops it for that alone.
  const mail: AdapterFor<"mail"> = defineAdapter({
    handling: testHandling("test-mail", "mail"),
    create: () => ({
      search: notUsedHere,
      readThread: notUsedHere,
      organize: notUsedHere,
      draft: notUsedHere,
      send: notUsedHere,
    }),
  });
  const entries = {
    "stacks.test": {
      llm: { adapters: ["test-llm"], routes: { "test-llm": table } },
      channel: {},
      search: [],
      mail: ["test-mail"],
      payments: [],
      telemetry: ["db"],
      anchor: [],
    },
    "markets.us.stack": "test",
    "markets.us.status": "live",
    "markets.us.features.moneyDesk": true,
    "markets.us.dataPolicy": {
      allowProcessingIn: ["US", "GLOBAL"],
      allowAtRestIn: ["US", "GLOBAL"],
      allowMetadataIn: ["US", "GLOBAL"],
      requireNoTraining: true,
      requireZdrFor: [],
      minEnforcement: "none",
      namedExceptions: [],
    },
  } satisfies Readonly<Record<string, JsonValue>>;

  async function gatesWith(
    rows: readonly OverrideEntry[],
    more: Readonly<Record<string, JsonValue>> = {},
    extra: readonly AnyAdapterDefinition[] = []
  ) {
    const tree = Object.entries({ ...entries, ...more }).reduce<JsonValue>(
      (current, [path, value]) => setAtPath(current, path, value),
      controlPlaneTree(controlPlane)
    );
    const result = validateControlPlane(tree);
    if (!result.ok) throw new Error(result.issues.join("\n"));
    const written: AuditEventInput[] = [];
    const composition = createComposition({
      file: result.plane,
      registry: [...adapterRegistry, llm, mail, ...extra],
      production: false,
      now: Date.now,
      readSignoffs: readEverySignoff,
      readEnv: () => undefined,
      readDbOverrides: () => Promise.resolve(rows),
      ledgerWriter: {
        append: (event) => {
          written.push(event);
          return Promise.resolve();
        },
      },
      onObservabilityError: () => undefined,
    });
    const ctl = {
      market: "us",
      signal: new AbortController().signal,
      correlationHash: "c".repeat(32),
      trace: { traceId: "d".repeat(32), turnKey: "turn-1" },
    };
    seen.length = 0;
    await composition
      .stackFor("us")
      .llm.runtimeModel({ route: "coordinator" }, ctl);
    const [request] = seen;
    if (!request?.admitCall || !request.admitToolCall) {
      throw new Error("The route carried no gates.");
    }
    return { request, written, composition };
  }

  const tightened = [
    { path: "rules.allow-reversible.effect", value: "require_approval" },
  ];

  it("under a rule tightened to ask first, takes a reversible tool off the request and refuses it by name", async () => {
    const { request } = await gatesWith(tightened);
    const admission = await request.admitCall?.({
      features: [],
      hostedTools: [],
      tools: ["money-note"],
      codeTexts: { system: 0, describedTools: [], session: [], person: [] },
    });
    expect(admission?.droppedTools).toContain("money-note");
    await expect(
      request.admitToolCall?.({ toolName: "money-note", toolCallId: "c1" })
    ).rejects.toMatchObject({ code: "llm.tool_not_granted" });
  });

  it("with the rule as it ships, still runs it, so the case above means something", async () => {
    const { request } = await gatesWith([]);
    const admission = await request.admitCall?.({
      features: [],
      hostedTools: [],
      tools: ["money-note"],
      codeTexts: { system: 0, describedTools: [], session: [], person: [] },
    });
    expect(admission?.droppedTools).not.toContain("money-note");
    await expect(
      request.admitToolCall?.({ toolName: "money-note", toolCallId: "c1" })
    ).resolves.toBeUndefined();
  });

  it("under the tightened rule, still admits an irreversible tool, which asks for itself, with its intent row", async () => {
    const { request, written, composition } = await gatesWith(tightened);
    await expect(
      request.admitToolCall?.({ toolName: "gmail-send", toolCallId: "c2" })
    ).resolves.toBeUndefined();
    await composition.flushObservability();
    expect(
      written.some(
        (event) =>
          event.type === "action.irreversible_intent" &&
          event.reasonCode === "gmail-send"
      )
    ).toBe(true);
  });

  /**
   * What is offered reads the gate the same way the gate holds: a reversible tool under a rule
   * tightened to ask is refused, so it is not offered either, and an irreversible one still is,
   * as it asks for itself (tools-1, decision A2B10).
   */
  describe("what is offered under a rule tightened to ask first", () => {
    const ctl = {
      market: "us",
      signal: new AbortController().signal,
      correlationHash: "c".repeat(32),
    };

    async function abilitiesUnder(rows: readonly OverrideEntry[]) {
      const { offeredByTheGate } = await import("@agent/lib/messaging/offered");
      const { composition } = await gatesWith(rows);
      const stack = composition.stackFor("us");
      // The one read the abilities note, the app's help and the tone eval all take.
      return readAbilities({
        available: () => Promise.resolve(true),
        offered: offeredByTheGate(stack, ctl),
        features: {},
        personalMemory: true,
      });
    }

    it("is read the one way by every caller that lists what is offered", async () => {
      const { readFile } = await import("node:fs/promises");
      for (const file of [
        "agent/lib/messaging/inbound.ts",
        "agent/lib/app/views.ts",
        "scripts/tone-eval.ts",
      ]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Three files, in order.
        const source = await readFile(file, "utf8");
        expect(source, `${file} reads the gate its own way`).toContain(
          "offered: offeredByTheGate(stack, "
        );
        expect(source).not.toMatch(/outcome !== "deny"/u);
      }
      const start = await readFile("agent/lib/orchestration/start.ts", "utf8");
      expect(
        start,
        "a worker's tool list reads the gate its own way"
      ).toContain("gateOffers(decision.outcome, entry.effectClass)");
      expect(start).not.toMatch(/outcome !== "deny"/u);
    });

    it("lists no reminders, which the gate would refuse", async () => {
      expect((await abilitiesUnder(tightened)).reminders).toBe(false);
    });

    it("lists them with the rule as it ships", async () => {
      expect((await abilitiesUnder([])).reminders).toBe(true);
    });

    it("still offers a worker an irreversible tool, which asks for itself", async () => {
      const { gateOffers } = await import("@agent/lib/messaging/offered");
      const { composition } = await gatesWith(tightened);
      const stack = composition.stackFor("us");
      const reversible = await stack.authorize(
        { tool: "schedules-create", effectClass: "reversible" },
        ctl
      );
      const irreversible = await stack.authorize(
        { tool: "gmail-send", effectClass: "irreversible" },
        ctl
      );
      expect(gateOffers(reversible.outcome, "reversible")).toBe(false);
      expect(gateOffers(irreversible.outcome, "irreversible")).toBe(true);
    });
  });

  /** Meeting notes from any of its three providers (AF13), not Granola's alone. */
  describe("meeting notes with Fathom on and Granola off", () => {
    const features = { fathomConnector: true, granolaConnector: false };
    const notes: AdapterFor<"meeting-notes"> = defineAdapter({
      handling: testHandling("test-notes", "meeting-notes", {
        features: { fathomConnector: {} },
      }),
      create: () => ({ list: notUsedHere, read: notUsedHere }),
    });

    it("keeps the tool on the request", async () => {
      const { request } = await gatesWith(
        [],
        {
          "markets.us.features.fathomConnector": features.fathomConnector,
          "markets.us.features.granolaConnector": features.granolaConnector,
          "stacks.test.meeting-notes": ["test-notes"],
        },
        [notes]
      );
      const admission = await request.admitCall?.({
        features: [],
        hostedTools: [],
        tools: ["meeting-notes"],
        codeTexts: { system: 0, describedTools: [], session: [], person: [] },
      });
      expect(admission?.droppedTools).not.toContain("meeting-notes");
    });

    it("says meeting notes are there", async () => {
      const abilities = await readAbilities({
        available: () => Promise.resolve(true),
        offered: () => Promise.resolve(true),
        features,
        personalMemory: true,
      });
      expect(abilities.meetingNotes).toBe(true);
    });
  });
});

describe("what the provenance layer reads a money or message tool as (finding 291, decision A2B9)", () => {
  it("names every irreversible tool that moves money, and the desks that book or tell a seller, never as a bare write", async () => {
    const { actsOf } = await import("@core/dataflow/acts");
    const money = new Set(["payee", "amount"]);
    // Desks with no money slot of their own that still book, or tell a seller something.
    const desks = new Set([
      "cancel_tickets",
      "confirm_payment_mandate",
      "manage_trip",
      "order_issue",
      "after_sale_cancel",
      "after_sale_return",
    ]);
    const unnamed = Object.entries(controlPlane.tools).flatMap(
      ([name, row]) => {
        if (row.effectClass !== "irreversible") return [];
        const slots = Object.values(row.slots ?? {});
        if (!desks.has(name) && !slots.some((slot) => money.has(slot))) {
          return [];
        }
        const acts = actsOf(name, row.effectClass);
        return acts.length === 1 && acts[0] === "write" ? [name] : [];
      }
    );
    expect(unnamed).toEqual([]);
  });
});
