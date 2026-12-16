/**
 * Real gate, source, recorder and engine, and the real OpenAI adapter against a fake
 * vendor server. Each of these started as an attack that worked.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jsonObjectSchema } from "@core/control-plane/types";
import { checkControlPlaneAtBoot } from "@compose/boot";
import { openDoor } from "@compose/door";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { CompositionOptions } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type {
  ControlPlaneInput,
  DataHandlingInput,
  DecisionRow,
  JsonObject,
} from "@core/control-plane/types";
import type { AdapterFor, AnyAdapterDefinition } from "@core/ports/catalog";
import type { ChannelPort } from "@core/ports/channel";
import { defineAdapter, plannedAdapter, PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { LlmPort, RuntimeModel } from "@core/ports/llm";
import type { SearchPort } from "@core/ports/search";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";
import { testHandling, testNow, testPlane } from "@tests/helpers/control-plane";
import { readEverySignoff } from "@tests/helpers/compliance";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

function ctlFor(market = "us", extra: Partial<Ctl> = {}): Ctl {
  return { market, signal: new AbortController().signal, ...extra };
}

function searchAdapter(
  id: string,
  calls: string[],
  edit?: Partial<DataHandlingInput>
): AdapterFor<"search"> {
  return defineAdapter({
    handling: testHandling(id, "search", edit),
    create: () => ({
      search: () => {
        calls.push(id);
        return Promise.resolve({ hits: [], latencyMs: 1 });
      },
    }),
  });
}

function channelAdapter(
  id: string,
  sent: string[],
  edit?: Partial<DataHandlingInput>
): AdapterFor<"channel"> {
  const outcome = { mode: "native" } as const;
  const port: ChannelPort = {
    capabilities: () => Promise.reject(new Error("unused")),
    policy: () => Promise.reject(new Error("unused")),
    dataPath: () => Promise.reject(new Error("unused")),
    acknowledge: () => Promise.resolve(outcome),
    markSeen: () => Promise.resolve(outcome),
    showWorking: () => Promise.resolve({ stop: () => Promise.resolve() }),
    stopWorking: () => Promise.resolve(),
    say: (conversation, bubbles, _options, ctl) => {
      sent.push(
        `${id}:${ctl.signal.aborted ? "aborted" : "live"}:${bubbles[0]?.text ?? ""}`
      );
      return Promise.resolve([outcome]);
    },
    react: () => Promise.resolve(outcome),
    sendFile: () => Promise.resolve(outcome),
    sendVoice: () => Promise.resolve(outcome),
    askChoice: () => Promise.resolve(outcome),
    handoff: () => Promise.resolve(outcome),
    edit: () => Promise.resolve(outcome),
    unsend: () => Promise.resolve(outcome),
    initiate: () => Promise.resolve(outcome),
    onEvent: () => Promise.resolve(),
    receiveWebhook: () => Promise.resolve({ outcome: "accepted", events: [] }),
  };
  return defineAdapter({
    handling: testHandling(id, "channel", edit),
    create: () => port,
  });
}

const placeholders: readonly AnyAdapterDefinition[] = [
  plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-a", "llm") }),
  plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-b", "llm") }),
  plannedAdapter<"channel", ChannelPort>({
    handling: testHandling("chat-a", "channel"),
  }),
  plannedAdapter<"channel", ChannelPort>({
    handling: testHandling("chat-b", "channel"),
  }),
  plannedAdapter<"search", SearchPort>({
    handling: testHandling("search-a", "search"),
  }),
  plannedAdapter<"search", SearchPort>({
    handling: testHandling("search-b", "search"),
  }),
];

function servingLlm(id: string): AdapterFor<"llm"> {
  const port: LlmPort = {
    decide: () => Promise.reject(new Error("unused")),
    complete: () => Promise.reject(new Error("unused")),
    runtimeModel: () => Promise.reject(new Error("unused")),
  };
  return defineAdapter({
    handling: testHandling(id, "llm"),
    create: () => port,
  });
}

function compositionWith(
  registry: readonly AnyAdapterDefinition[],
  edit?: (input: ControlPlaneInput) => void,
  options: Partial<CompositionOptions> = {}
) {
  const rows: DecisionRow[] = [];
  const composition = createComposition({
    file: testPlane(edit),
    registry: [
      ...placeholders.filter(
        (entry) => !registry.some((definition) => definition.id === entry.id)
      ),
      ...registry,
    ],
    readEnv: () => undefined,
    production: true,
    now: () => testNow,
    decisionSink: (batch) => {
      rows.push(...batch);
      return Promise.resolve();
    },
    fetch,
    refreshMs: 0,
    ...options,
  });
  return { composition, rows };
}

const envOverride = (value: string) => (name: string) =>
  name === "CONTROL_PLANE_OVERRIDES" ? value : undefined;

const killSearchA = { path: "adapters.search-a.enabled", value: false };

describe("stored kill switches and a process that just started", () => {
  it("a cold process with the database down serves nothing", async () => {
    const calls: string[] = [];
    const { composition } = compositionWith(
      [searchAdapter("search-a", calls)],
      undefined,
      { readDbOverrides: () => Promise.reject(new Error("database down")) }
    );
    await expect(
      composition.stackFor("us").search.search({ text: "q" }, ctlFor())
    ).rejects.toMatchObject({ code: "control_plane.unavailable" });
    expect(calls).toEqual([]);
  });

  it("a cold process keeps a stored kill when one other row cannot apply", async () => {
    const calls: string[] = [];
    const { composition } = compositionWith(
      [searchAdapter("search-a", calls), searchAdapter("search-b", calls)],
      undefined,
      {
        readDbOverrides: () =>
          Promise.resolve([
            killSearchA,
            { path: "rules.renamed-by-a-deploy.enabled", value: false },
          ]),
      }
    );
    await composition.stackFor("us").search.search({ text: "q" }, ctlFor());
    expect(calls).toEqual(["search-b"]);
  });

  it("a hot process keeps its last good plane through an outage", async () => {
    const calls: string[] = [];
    let healthy = true;
    const { composition } = compositionWith(
      [searchAdapter("search-a", calls), searchAdapter("search-b", calls)],
      undefined,
      {
        readDbOverrides: () =>
          healthy
            ? Promise.resolve([killSearchA])
            : Promise.reject(new Error("down")),
      }
    );
    await composition.source.refresh();
    healthy = false;
    await composition.source.refresh();
    await composition.stackFor("us").search.search({ text: "q" }, ctlFor());
    expect(calls).toEqual(["search-b"]);
  });
});

describe("the emergency env kill", () => {
  it("one bad entry does not throw away the kill beside it", async () => {
    const calls: string[] = [];
    const { composition, rows } = compositionWith(
      [searchAdapter("search-a", calls), searchAdapter("search-b", calls)],
      undefined,
      {
        readEnv: envOverride(
          JSON.stringify({
            "adapters.search-a.enabled": false,
            "markets.typo.status": "off",
          })
        ),
      }
    );
    await composition.stackFor("us").search.search({ text: "q" }, ctlFor());
    expect(calls).toEqual(["search-b"]);
    await composition.flushDecisions();
    expect(rows[0]?.reason).toBe("toggle.adapter_off");
  });

  it("a process with an override it cannot read serves nothing", async () => {
    const calls: string[] = [];
    const { composition } = compositionWith(
      [searchAdapter("search-a", calls)],
      undefined,
      { readEnv: envOverride('{"adapters.search-a.enabled":false') }
    );
    await expect(
      composition.stackFor("us").search.search({ text: "q" }, ctlFor())
    ).rejects.toMatchObject({ code: "control_plane.unavailable" });
    expect(calls).toEqual([]);
    await expect(
      checkControlPlaneAtBoot(composition, () => undefined)
    ).rejects.toThrow("control plane is unavailable");
  });

  it("boot still passes on a healthy config", async () => {
    const { composition } = compositionWith([
      servingLlm("llm-a"),
      channelAdapter("chat-a", []),
    ]);
    await expect(
      checkControlPlaneAtBoot(composition, () => undefined)
    ).resolves.toBeDefined();
  });
});

describe("the door, which runs before any market is known", () => {
  const conversation = { channel: "telegram", conversationId: "c" } as const;

  it("a per-market kill stops a decline going out through the killed adapter", async () => {
    const sent: string[] = [];
    const { composition } = compositionWith(
      [channelAdapter("chat-a", sent)],
      (input) => {
        const market = input.markets.us;
        if (market) market.adapters = { "chat-a": { enabled: false } };
      }
    );
    const door = await openDoor(composition, "telegram");
    const outcomes = await door?.decline(
      conversation,
      "declined",
      "key",
      ctlFor()
    );
    expect(outcomes).toEqual([{ mode: "blocked", reason: "market" }]);
    expect(sent).toEqual([]);
  });

  it("a decline in another market still goes out", async () => {
    const sent: string[] = [];
    const { composition } = compositionWith(
      [channelAdapter("chat-a", sent)],
      (input) => {
        const market = input.markets.us;
        if (market) market.adapters = { "chat-a": { enabled: false } };
      }
    );
    const door = await openDoor(composition, "telegram");
    await door?.decline(conversation, "declined", "key", ctlFor("au"));
    expect(sent).toEqual(["chat-a:live:declined"]);
  });

  it("gives no raw adapter to anyone", () => {
    const { composition } = compositionWith([channelAdapter("chat-a", [])]);
    expect(Object.keys(composition)).not.toContain("channelAdapter");
  });
});

describe("decision rows", () => {
  it("a port with nothing listed still leaves a row when it denies", async () => {
    const { composition, rows } = compositionWith(
      [searchAdapter("search-a", [])],
      (input) => {
        const market = input.markets.us;
        if (market) market.overrides = { search: [] };
      }
    );
    await expect(
      composition.stackFor("us").search.search({ text: "q" }, ctlFor())
    ).rejects.toMatchObject({ code: "chain.empty" });
    await composition.flushDecisions();
    expect(rows).toMatchObject([
      { market: "us", port: "search", adapter: null, outcome: "deny" },
    ]);
  });

  it("a market that does not exist still leaves a row", async () => {
    const { composition, rows } = compositionWith([
      searchAdapter("search-a", []),
    ]);
    await expect(
      composition
        .stackFor("ghost")
        .search.search({ text: "q" }, ctlFor("ghost"))
    ).rejects.toMatchObject({ code: "chain.empty" });
    await composition.flushDecisions();
    expect(rows).toMatchObject([
      { market: "ghost", reason: "market.unknown", outcome: "deny" },
    ]);
  });

  it("someone declined before any market was known leaves a row with no market", async () => {
    const { composition, rows } = compositionWith([]);
    await composition.source.refresh();
    composition.recordPreMarketDecline("entry.unproven_sender");
    await composition.flushDecisions();
    expect(rows).toMatchObject([
      {
        market: "__none__",
        reason: "entry.unproven_sender",
        outcome: "deny",
      },
    ]);
  });
});

interface CallMessage {
  readonly role: "user" | "assistant";
  readonly content: readonly object[];
}

interface CallTool {
  readonly type: "provider" | "function";
  readonly name: string;
  readonly id?: string;
  readonly args?: JsonObject;
  readonly description?: string;
  readonly inputSchema?: JsonObject;
}

interface ModelCall {
  readonly abortSignal: AbortSignal;
  readonly reasoning: string;
  readonly prompt: readonly CallMessage[];
  readonly tools?: readonly CallTool[];
}

interface CallableModel extends RuntimeModel {
  doGenerate(options: ModelCall): Promise<object>;
}

function isCallable(model: RuntimeModel): model is CallableModel {
  return "doGenerate" in model;
}

/** The port hands out an opaque handle. Only something driving a model opens it. */
function asCallable(model: RuntimeModel) {
  if (!isCallable(model)) throw new TypeError("Not a model.");
  return model;
}

function functionTool(name: string): CallTool {
  return {
    type: "function",
    name,
    description: "x",
    inputSchema: { type: "object", properties: {} },
  };
}

describe("what reaches the wire for a model call", () => {
  let fake: FakeOpenai;
  beforeAll(async () => {
    fake = await startFakeOpenai();
  });
  afterAll(async () => {
    await fake.close();
  });

  const rows: DecisionRow[] = [];
  let composition: ReturnType<typeof createComposition> | undefined;

  function stack(overrides: JsonObject) {
    composition = createComposition({
      decisionSink: (batch) => {
        rows.push(...batch);
        return Promise.resolve();
      },
      file: controlPlane,
      registry: adapterRegistry,
      production: true,
      now: () => Date.parse("2026-11-10T12:00:00Z"),
      fetch: fake.fetch,
      readSignoffs: readEverySignoff,
      readEnv: (name) => {
        if (name === "OPENAI_API_KEY") return "test-key";
        if (name === "CONTROL_PLANE_OVERRIDES") {
          return JSON.stringify({ "markets.us.status": "beta", ...overrides });
        }
        return undefined;
      },
    });
    return composition.stackFor("us", { asDeployment: true });
  }

  /** The model the framework would drive, called the way the framework calls it. */
  async function generate(
    overrides: JsonObject,
    call: {
      readonly prompt: readonly CallMessage[];
      readonly tools?: readonly CallTool[];
    }
  ) {
    const binding = await stack(overrides).llm.runtimeModel(
      { route: "coordinator" },
      ctlFor("us")
    );
    fake.requests.length = 0;
    fake.script({ kind: "text", text: "ok" });
    await asCallable(binding.model).doGenerate({
      abortSignal: new AbortController().signal,
      reasoning: "low",
      ...call,
    });
  }

  const hostedSearch = {
    type: "provider",
    id: "openai.web_search",
    name: "web_search",
    args: {},
  } as const;
  const text = [
    { role: "user", content: [{ type: "text", text: "weather?" }] },
  ] as const;
  const ruleRows = controlPlane.rules.map((rule) =>
    jsonObjectSchema.parse(rule)
  );
  const toolsOnWire = () => JSON.stringify(fake.requests[0]?.body.tools ?? []);
  const image = {
    type: "file",
    mediaType: "image/png",
    data: { type: "data", data: new Uint8Array([1, 2, 3]) },
  };

  it("lists hosted search when nothing denies it, and records the exception", async () => {
    rows.length = 0;
    await generate({}, { prompt: text, tools: [hostedSearch] });
    expect(toolsOnWire()).toContain("web_search");
    await composition?.flushDecisions();
    expect(rows.map((row) => row.reason)).toContain("public-web");
  });

  it.each([
    [
      "the search adapter is killed",
      { "adapters.openai-web-search.enabled": false },
    ],
    ["the market lists no search", { "markets.us.overrides.search": [] }],
    [
      "the market does not list the public-web exception",
      { "markets.us.dataPolicy.namedExceptions": ["abuse-carveout"] },
    ],
  ])("takes hosted search off the wire when %s", async (_name, overrides) => {
    await generate(overrides, { prompt: text, tools: [hostedSearch] });
    expect(fake.requests).toHaveLength(1);
    expect(toolsOnWire()).not.toContain("web_search");
  });

  it("offers no hosted tool that no adapter's declaration covers", async () => {
    await generate(
      {},
      {
        prompt: text,
        tools: [
          {
            type: "provider",
            id: "openai.code_interpreter",
            name: "code_interpreter",
            args: {},
          },
        ],
      }
    );
    expect(toolsOnWire()).not.toContain("code_interpreter");
  });

  it("refuses an image in a person's newest message where vision is off", async () => {
    await expect(
      generate(
        { "markets.us.features.vision": false },
        { prompt: [{ role: "user", content: [image] }] }
      )
    ).rejects.toMatchObject({ reason: "refused_by_policy" });
    expect(fake.requests).toEqual([]);
  });

  it("takes an old image out instead of wedging the conversation", async () => {
    await generate(
      { "markets.us.features.vision": false },
      {
        prompt: [
          { role: "user", content: [image] },
          { role: "assistant", content: [{ type: "text", text: "nice" }] },
          { role: "user", content: [{ type: "text", text: "and now?" }] },
        ],
      }
    );
    const wire = JSON.stringify(fake.requests[0]?.body.input);
    expect(wire).toContain("not available in this market");
    expect(wire).not.toContain("input_image");
  });

  it("sends an image where vision is on", async () => {
    await generate({}, { prompt: [{ role: "user", content: [image] }] });
    expect(JSON.stringify(fake.requests[0]?.body.input)).toContain(
      "input_image"
    );
  });

  it("offers a tool only where its port has something the market may use", async () => {
    await generate(
      {},
      {
        prompt: text,
        tools: [functionTool("web_search"), functionTool("gmail-search")],
      }
    );
    const wire = toolsOnWire();
    // openai-web-search has its key here. The Google adapter is not built.
    expect(wire).toContain('"web_search"');
    expect(wire).not.toContain("gmail-search");
  });

  it("takes a tool off the wire when its port is killed", async () => {
    await generate(
      { "markets.us.overrides.search": [] },
      { prompt: text, tools: [functionTool("web_search")] }
    );
    expect(toolsOnWire()).not.toContain("web_search");
  });

  it("offers no tool the table does not list", async () => {
    await generate(
      {},
      { prompt: text, tools: [functionTool("something_nobody_declared")] }
    );
    expect(toolsOnWire()).not.toContain("something_nobody_declared");
  });

  it("a rule can take a tool off the wire by name, with no deploy", async () => {
    await generate(
      {
        rules: [
          { id: "no-fetch", when: { tool: "web_fetch" }, effect: "deny" },
          ...ruleRows,
        ],
      },
      {
        prompt: text,
        tools: [functionTool("web_fetch"), functionTool("web_search")],
      }
    );
    const wire = toolsOnWire();
    expect(wire).not.toContain("web_fetch");
    expect(wire).toContain("web_search");
  });

  it("refuses a model call on a channel that is switched off", async () => {
    await expect(
      stack({ "markets.us.channels.imessage.enabled": false }).llm.runtimeModel(
        { route: "coordinator", channel: "imessage" },
        ctlFor("us")
      )
    ).rejects.toMatchObject({ code: "chain.empty" });
  });
});

describe("a failing adapter", () => {
  it("never fails over onto one the market may not use", async () => {
    const calls: string[] = [];
    const down: AdapterFor<"search"> = defineAdapter({
      handling: testHandling("search-a", "search"),
      create: () => ({
        search: () => {
          calls.push("search-a");
          return Promise.reject(
            new PortError("vendor.down", "down", { retryable: true })
          );
        },
      }),
    });
    const { composition } = compositionWith([
      down,
      searchAdapter("search-b", calls, { reviewBy: "2020-01-01" }),
    ]);
    await expect(
      composition.stackFor("us").search.search({ text: "q" }, ctlFor())
    ).rejects.toThrow("down");
    expect(calls).toEqual(["search-a"]);
  });
});
