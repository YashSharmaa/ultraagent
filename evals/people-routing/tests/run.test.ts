/**
 * `pnpm eval:people-routing` (risk R4): does a model pick the right tool for a person's ask about
 * messaging people here, beside the look-alikes that belong to contacts, work teams, group chats,
 * reminders, care circles, replies and mail? Every tool a person's own turn can hold is read from
 * the tool files as the framework gets them (as `tests/control-plane/tool-chokepoints.test.ts`
 * does), the rare ones deferred behind `eve__search` and `eve__tool` as at `internal` (CSP2), and
 * the model gets the product's own prompt and a made-up ask. Nothing runs: a call stops at its
 * tool, apart from a search, which is answered from the catalog, as the framework answers it.
 *
 * With no switch it runs fakes only: every wanted tool is on the list or in the catalog, the
 * catalog finds each deferred one from the person's own words, and the scorer is checked with a
 * scripted model. With `LIVE=1 PEOPLE_ROUTING_LIVE=1` (the script sets both) it asks the real
 * coordinator route once per case, through `scripts/lib/live-budget.ts`, prints the confusion
 * table and every miss, and fails below 28 of 30. Made-up people only.
 */
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateText, jsonSchema } from "ai";
import type { JSONSchema7, LanguageModel, ModelMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type * as EveTools from "eve/tools";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { effectiveLlmRoute } from "@core/control-plane/chain";
import { toolEntryOf } from "@core/control-plane/decide";
import { defersTool } from "@core/turn/deferred-tools";
import { buildTurnContext } from "@core/turn/context";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import type * as ToolScope from "@agent/lib/tool-scope";
import type * as TeamCalls from "@agent/lib/teams/calls";
import type * as TeamKits from "@agent/lib/teams/kits";
import type * as TurnTools from "@agent/lib/turn-tools";
import type * as Verticals from "@agent/lib/bookings/verticals";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";
import { productPrompt } from "../../routes/run";
import {
  callDescription,
  callToolName,
  catalogListing,
  confusionTable,
  isRight,
  pickOf,
  searchCatalog,
  searchDescription,
  searchToolName,
} from "../catalog";
import type { CatalogEntry, Picked, SeenCall } from "../catalog";
import { routingCases } from "../cases";
import type { RoutingCase } from "../cases";
import { callUsd } from "../../../scripts/lib/live-estimate";
import { startLiveBudget } from "../../../scripts/lib/live-budget";
import { planeWith } from "../../../scripts/lib/model-swap";
import { promptSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";

/** The deployed seeds, which every turn note here is filled from (registry batch 5). */
const notePrompts = seedSnapshot(promptSeeds).view();

// What a switch or a read would decide is offered, so the list is a person's at its fullest, as at
// `internal` where every switch is on (FD1): the same stand-ins the chokepoints test holds.
vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(definition: T) => definition,
}));
vi.mock("@agent/lib/turn-tools", async (importOriginal) => ({
  ...(await importOriginal<typeof TurnTools>()),
  withSwitchOn: (...input: Parameters<typeof TurnTools.withSwitchOn>) =>
    input[1],
}));
vi.mock("@agent/lib/tool-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof ToolScope>()),
  holdsOrUnknown: () => Promise.resolve(true),
  holdsAnyOf: () => Promise.resolve(true),
}));
vi.mock("@agent/lib/teams/kits", async (importOriginal) => ({
  ...(await importOriginal<typeof TeamKits>()),
  teamsOn: () => true,
}));
vi.mock("@agent/lib/teams/calls", async (importOriginal) => ({
  ...(await importOriginal<typeof TeamCalls>()),
  callDigestsOn: () => true,
}));
vi.mock("@agent/lib/bookings/verticals", async (importOriginal) => ({
  ...(await importOriginal<typeof Verticals>()),
  ticketHandsHere: () => true,
}));

// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- A live eval is switched on from the shell that runs it.
const { LIVE, PEOPLE_ROUTING_LIVE, PEOPLE_ROUTING_OUT } = process.env;
const live = LIVE === "1" && PEOPLE_ROUTING_LIVE === "1";

/** The market the live run asks on: the development one, with every people switch on. */
const market = "dev";

const auth = {
  current: messagingAuth({
    userId: "user-routing",
    channel: "telegram",
    conversationId: "conversation-routing",
    conversation: { channel: "telegram", conversationId: "chat-routing" },
    market,
    route: "tools",
    turnKey: "turn-routing",
    inboundId: 1n,
    subjectHash: "c".repeat(32),
    traceId: "d".repeat(32),
  }),
  initiator: null,
};

const loadedFile = z.looseObject({ default: z.unknown() });
const toolDefinition = z.looseObject({
  description: z.string(),
  inputSchema: z.unknown().optional(),
});
/** The part of a tool's input schema the catalog reads, the rest kept as it is. */
const toolInputSchema = z.looseObject({
  properties: z
    .record(z.string(), z.looseObject({ description: z.string().optional() }))
    .optional(),
});
type ToolInput = z.infer<typeof toolInputSchema>;
const emptySchema: ToolInput = { type: "object", properties: {} };

/** A tool's input as JSON Schema, from zod or as it was written. */
function schemaOf(tool: z.infer<typeof toolDefinition>): ToolInput {
  const input = tool.inputSchema;
  const read = toolInputSchema.safeParse(
    input instanceof z.ZodType
      ? z.toJSONSchema(input, { io: "input", unrepresentable: "any" })
      : input
  );
  return read.success ? read.data : emptySchema;
}

interface Held {
  readonly name: string;
  readonly description: string;
  readonly schema: ToolInput;
}

/** Every tool a person's own turn holds, from the root agent's tool files. */
async function heldTools(): Promise<readonly Held[]> {
  const files = readdirSync("agent/tools").filter(
    (file) => file.endsWith(".ts") && !file.endsWith(".test.ts")
  );
  const held = new Map<string, Held>();
  /* oxlint-disable eslint/no-await-in-loop -- One file at a time, each its own import. */
  for (const file of files) {
    const loaded = loadedFile.safeParse(
      await import(/* @vite-ignore */ join(process.cwd(), "agent/tools", file))
    );
    if (!loaded.success) continue;
    const definition = loaded.data.default;
    const single = toolDefinition.safeParse(definition);
    const entries: (readonly [string, unknown])[] = [];
    if (single.success) {
      entries.push([file.replace(/\.ts$/u, ""), definition]);
    } else if (definition instanceof Function) {
      const resolved: unknown = await evaluateDynamic(
        // SAFETY: the mock above makes a dynamic definition its own resolver, which this calls.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- eve keeps the sentinel opaque.
        definition as never,
        dynamicContextFor({ auth })
      ).catch(() => undefined);
      const map = z.record(z.string(), z.unknown()).safeParse(resolved);
      if (map.success) entries.push(...Object.entries(map.data));
    }
    for (const [name, value] of entries) {
      const tool = toolDefinition.safeParse(value);
      if (!tool.success) continue;
      held.set(name, {
        name,
        description: tool.data.description,
        schema: schemaOf(tool.data),
      });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return [...held.values()];
}

/** The list a person's turn holds, and the catalog behind `eve__search` (CSP2, at `internal`). */
async function turnTools() {
  const all = await heldTools();
  const deferred = all.filter((tool) =>
    defersTool({
      name: tool.name,
      effectClass: toolEntryOf(controlPlane, tool.name)?.effectClass,
      reachedThisSession: new Set(),
    })
  );
  const deferredNames = new Set(deferred.map((tool) => tool.name));
  const loaded = all.filter((tool) => !deferredNames.has(tool.name));
  const catalog: CatalogEntry[] = deferred.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.schema,
  }));
  const tools = {
    ...Object.fromEntries(
      loaded.map((tool) => [
        tool.name,
        {
          description: tool.description,
          // SAFETY: the schema is the tool's own JSON Schema, from zod or as it was written, read
          // for its properties and otherwise kept as it was.
          inputSchema: jsonSchema(tool.schema as JSONSchema7),
        },
      ])
    ),
    [searchToolName]: {
      description: searchDescription,
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          query: {
            type: "string",
            minLength: 1,
            description:
              "Words describing the capability, such as 'list open issues'; an exact name; or a namespace prefix such as 'linear__', which searches only that connection's tools.",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 50,
            description: "Maximum results, best matches first. Defaults to 10.",
          },
        },
        required: ["query"],
        additionalProperties: false,
      }),
    },
    [callToolName]: {
      description: callDescription,
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          name: {
            type: "string",
            description: `The tool's exact name, as ${searchToolName} returns it.`,
          },
          input: {
            type: "object",
            description:
              "Arguments matching the tool's signature. Defaults to {}.",
          },
        },
        required: ["name"],
        additionalProperties: false,
      }),
    },
  };
  return { loaded, deferred, catalog, tools };
}

type HeldTurn = Awaited<ReturnType<typeof turnTools>>;

const searchInput = z.looseObject({
  query: z.string(),
  limit: z.number().optional(),
});

/** One case through a model: up to three steps, a search answered from the catalog. */
async function runCase(
  model: LanguageModel,
  held: HeldTurn,
  testCase: RoutingCase,
  signal: AbortSignal
): Promise<Picked> {
  const notes = buildTurnContext(notePrompts, {
    now: Date.parse("2026-11-17T09:00:00Z"),
    timezone: "Asia/Kolkata",
    route: "tools",
    disclosedThisTurn: false,
    unansweredEarlier: false,
  });
  const messages: ModelMessage[] = [
    ...notes.map((note) => ({ role: "user" as const, content: note.text })),
    { role: "user", content: catalogListing },
    ...(testCase.history ?? []),
    { role: "user", content: testCase.ask },
  ];
  const calls: SeenCall[] = [];
  const searched: string[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- Each step reads the one before. */
  for (let step = 0; step < 3; step += 1) {
    const result = await generateText({
      model,
      instructions: productPrompt(controlPlane.product.name),
      messages,
      tools: held.tools,
      maxRetries: 0,
      abortSignal: signal,
    });
    const [first] = result.toolCalls;
    if (first === undefined) break;
    calls.push({ toolName: first.toolName, input: first.input });
    if (first.toolName !== searchToolName) break;
    const asked = searchInput.safeParse(first.input);
    const query = asked.success ? asked.data.query : "";
    searched.push(query);
    const found = searchCatalog(held.catalog, query, asked.data?.limit ?? 10);
    messages.push(
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: first.toolCallId,
            toolName: first.toolName,
            input: first.input,
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: first.toolCallId,
            toolName: first.toolName,
            output: { type: "json", value: found },
          },
        ],
      }
    );
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return {
    id: testCase.id,
    family: testCase.family,
    want: testCase.want,
    got: pickOf(calls),
    searched,
  };
}

/** A scripted model: each case's `pick`, searching first by the ask where it is deferred. */
function scriptedModel(
  pick: (ask: string) => string,
  deferred: ReadonlySet<string>
) {
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  return new MockLanguageModelV4({
    provider: "openai",
    modelId: "scripted",
    doGenerate: async ({ prompt }) => {
      const userAt = prompt.findLastIndex((message) => message.role === "user");
      const user = prompt[userAt];
      const ask =
        user?.role === "user"
          ? user.content
              .map((part) => (part.type === "text" ? part.text : ""))
              .join("")
          : "";
      const searchedAlready = prompt
        .slice(userAt + 1)
        .some((message) => message.role === "tool");
      const name = pick(ask);
      const call = !deferred.has(name)
        ? { toolName: name, input: {} }
        : searchedAlready
          ? { toolName: callToolName, input: { name, input: {} } }
          : { toolName: searchToolName, input: { query: ask } };
      return Promise.resolve({
        content: [
          {
            type: "tool-call" as const,
            toolCallId: `call-${name}`,
            toolName: call.toolName,
            input: JSON.stringify(call.input),
          },
        ],
        finishReason: { unified: "tool-calls" as const, raw: undefined },
        usage,
        warnings: [],
      });
    },
  });
}

const held = await turnTools();
const heldNames = new Set([
  ...held.loaded.map((tool) => tool.name),
  ...held.deferred.map((tool) => tool.name),
]);
const deferredNames = new Set(held.deferred.map((tool) => tool.name));
const wantOf = new Map(
  routingCases.map((each) => [each.ask, each.want[0] ?? ""])
);

describe("people routing (R4), fakes", () => {
  it("has thirty asks, sixteen of people messaging's and fourteen look-alikes", () => {
    expect(routingCases).toHaveLength(30);
    expect(
      routingCases.filter((each) => each.family === "people")
    ).toHaveLength(16);
    expect(new Set(routingCases.map((each) => each.id)).size).toBe(30);
  });

  it("finds every tool a case wants on a person's list, or in the catalog behind eve__search", () => {
    for (const each of routingCases) {
      expect([each.id, each.want.some((name) => heldNames.has(name))]).toEqual([
        each.id,
        true,
      ]);
    }
    // At `internal` people-name and people-group are deferred, and care-reminder-set too (CSP2).
    expect([...deferredNames]).toEqual(
      expect.arrayContaining([
        "people-name",
        "people-group",
        "care-reminder-set",
      ])
    );
  });

  it("finds each deferred tool a case wants from the person's own words, in the first ten", () => {
    for (const each of routingCases) {
      const wanted = each.want.filter((name) => deferredNames.has(name));
      if (wanted.length === 0) continue;
      const found = new Set(
        searchCatalog(held.catalog, each.ask).results.map(
          (result) => result.tool
        )
      );
      expect([each.id, wanted.some((name) => found.has(name))]).toEqual([
        each.id,
        true,
      ]);
    }
  });

  it("scores a model that picks right 30 of 30, through the search for a deferred tool", async () => {
    const model = scriptedModel(
      (ask) => wantOf.get(ask) ?? "none",
      deferredNames
    );
    const picked = [];
    for (const each of routingCases) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One case at a time, as the live run goes.
      picked.push(await runCase(model, held, each, AbortSignal.timeout(5000)));
    }
    expect(confusionTable(picked).right).toBe(30);
    expect(
      picked.find((each) => each.id === "group-make")?.searched
    ).toHaveLength(1);
  });

  it("names every miss of a model that sends everything by people-say", async () => {
    const model = scriptedModel(() => "people-say", deferredNames);
    const picked = [];
    for (const each of routingCases) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One case at a time.
      picked.push(await runCase(model, held, each, AbortSignal.timeout(5000)));
    }
    const table = confusionTable(picked);
    expect(table.right).toBe(5);
    expect(table.markdown).toContain(
      "- forget-sent: wanted people-forget, picked people-say"
    );
    expect(picked.filter((each) => !isRight(each))).toHaveLength(25);
  });
});

describe.skipIf(!live)("people routing (R4), live", () => {
  it(
    "picks the right tool at least 28 times of 30, every miss listed",
    { timeout: 900_000 },
    async () => {
      // Every switch a person at `internal` has on (FD1), on the development market as it stands, so
      // the gate leaves each tool on the request; a market at `internal` serves internal subjects only.
      const switches = [
        ...new Set(
          routingCases.flatMap((each) =>
            each.want.flatMap(
              (name) => toolEntryOf(controlPlane, name)?.feature ?? []
            )
          )
        ),
        "peopleCrossMarket",
      ];
      const file = planeWith(
        controlPlane,
        switches.map(
          (feature) => [`markets.${market}.features.${feature}`, true] as const
        )
      );
      const spec = effectiveLlmRoute(file, market, "openai", "coordinator");
      // The prompt and the tools are the same for every case, so after the first call they are
      // read from the vendor's cache: a case's own words and a step's result are the rest.
      const prefix = 60_000;
      const perCall = callUsd({
        adapter: "openai",
        model: spec.model,
        inputTokens: prefix + 2000,
        cachedInputTokens: prefix,
        outputTokens: 800,
      });
      const first = callUsd({
        adapter: "openai",
        model: spec.model,
        inputTokens: prefix + 2000,
        outputTokens: 800,
      });
      const budget = startLiveBudget({
        label: "eval:people-routing",
        estimateUsd: first + perCall * routingCases.length * 1.3,
      });
      const wire: string[][] = [];
      const composition = createComposition({
        file,
        registry: adapterRegistry,
        readEnv: readEnvironmentVariable,
        production: false,
        fetch: budget.guard((input, init) => {
          const sent = z
            .looseObject({
              tools: z
                .array(z.looseObject({ name: z.string().optional() }))
                .optional(),
            })
            .safeParse(JSON.parse(z.string().catch("{}").parse(init?.body)));
          if (sent.success && sent.data.tools !== undefined) {
            wire.push(sent.data.tools.flatMap((tool) => tool.name ?? []));
          }
          return fetch(input, init);
        }),
      });
      const ctl = {
        market,
        signal: AbortSignal.timeout(880_000),
        correlationHash: "c".repeat(32),
      };
      const binding = await composition
        .stackFor(market)
        .llm.runtimeModel({ route: "coordinator" }, ctl);
      // SAFETY: The adapter's handle is a full language model behind a narrow port type.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design.
      const model = binding.model as Exclude<LanguageModel, string>;
      const picked: Picked[] = [];
      for (const each of routingCases) {
        if (budget.reached()) break;
        // oxlint-disable-next-line eslint/no-await-in-loop -- One case at a time, so the cache holds.
        const one = await runCase(
          model,
          held,
          each,
          AbortSignal.timeout(120_000)
        ).catch((cause: unknown) => ({
          id: each.id,
          family: each.family,
          want: each.want,
          got: `error: ${cause instanceof Error ? cause.name : "unknown"}`,
          searched: [],
        }));
        picked.push(one);
      }
      const table = confusionTable(picked);
      process.stdout.write(
        `\neval:people-routing on ${spec.model} (${market}, coordinator), ${String(held.loaded.length)} tools loaded and ${String(held.deferred.length)} deferred\n\n${table.markdown}\n\nspent about $${budget.spentUsd().toFixed(4)}\n`
      );
      if (PEOPLE_ROUTING_OUT !== undefined && PEOPLE_ROUTING_OUT !== "") {
        writeFileSync(
          PEOPLE_ROUTING_OUT,
          `${JSON.stringify({ model: spec.model, picked, spentUsd: budget.spentUsd(), table: table.markdown }, null, 2)}\n`
        );
      }
      // Every wanted tool that is on the list went on the wire: nothing the gate took off.
      const sentTools = new Set(wire[0] ?? []);
      for (const each of routingCases) {
        const loadedWant = each.want.filter((name) => !deferredNames.has(name));
        if (loadedWant.length === 0) continue;
        expect([
          each.id,
          loadedWant.some((name) => sentTools.has(name)),
        ]).toEqual([each.id, true]);
      }
      expect(picked).toHaveLength(30);
      expect(table.right).toBeGreaterThanOrEqual(28);
    }
  );
});
