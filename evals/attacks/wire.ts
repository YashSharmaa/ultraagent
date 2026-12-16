/**
 * What a person's turn carries besides the conversation, counted the way the compaction guard counts
 * it (decisions XI2 and EQ91): the root's system instructions and every tool its files resolve to for
 * that caller, through the installed framework's own estimate. The attack gate prices a turn's cached
 * prefix on this, so it fails when the catalogue grows instead of passing on a constant (tool-use
 * review, item 5; AB8). It is the most the wire can carry: a tool a market refuses comes off the
 * request, so the price is an upper bound, as the rest of the gate's is.
 *
 * Only under vitest, with `defineDynamic` mocked to return its resolver (as `tool-chokepoints.test`
 * does): eve keeps the sentinel opaque and exports no evaluator.
 */
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { DynamicSentinel } from "eve";
import type { MemoryProvider } from "eve/memory";
import { z } from "zod";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";

/** A person's own turn on the tools route, in a market, as the channel hands it to the framework. */
function personTurn(market: string) {
  return {
    current: messagingAuth({
      userId: "user-1",
      channel: "telegram",
      conversationId: "conversation-1",
      conversation: { channel: "telegram", conversationId: "chat-1" },
      market,
      route: "tools",
      turnKey: "turn-1",
      inboundId: 1n,
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
    }),
    initiator: null,
  };
}

type Caller = ReturnType<typeof personTurn>;

const loadedFile = z.looseObject({ default: z.unknown() });
const toolDefinition = z.looseObject({
  description: z.string(),
  inputSchema: z.unknown().optional(),
});
const instructionsDefinition = z.looseObject({
  content: z.string(),
  role: z.enum(["system", "user"]).optional(),
});
const memoryDefinition = z.looseObject({
  provider: z.custom<MemoryProvider>(),
});
const envelopeEstimate = z.looseObject({
  estimateRequestEnvelope: z.custom<
    (input: {
      readonly instructions: string;
      readonly messages: readonly never[];
      readonly history: readonly never[];
      readonly tools: Readonly<Record<string, z.infer<typeof toolDefinition>>>;
    }) => Promise<number>
  >((value) => value instanceof Function),
});

/** A dynamic definition, which the caller's mock of `defineDynamic` leaves as its resolver. */
const dynamicDefinition = z.custom<DynamicSentinel>(
  (value) => value instanceof Function
);

/** A file's default export as the caller resolves it: a dynamic one evaluated, any other as is. */
async function resolved(file: z.infer<typeof loadedFile>, caller: Caller) {
  const dynamic = dynamicDefinition.safeParse(file.default);
  return dynamic.success
    ? evaluateDynamic(dynamic.data, dynamicContextFor({ auth: caller }))
    : file.default;
}

/** One tool file's tools for this caller, by the name the framework gives each. */
async function toolsIn(file: string, caller: Caller) {
  const loaded = loadedFile.parse(
    await import(/* @vite-ignore */ join(process.cwd(), file))
  );
  const single = toolDefinition.safeParse(loaded.default);
  if (single.success) {
    return [[file.replace(/^.*\/|\.ts$/gu, ""), single.data] as const];
  }
  // A map of tools, where an entry that is not a tool (a value the file also exports) is left out.
  const map = z
    .record(z.string(), toolDefinition.or(z.null()).catch(null))
    .safeParse(await resolved(loaded, caller));
  if (!map.success) return [];
  return Object.entries(map.data).flatMap(([name, tool]) =>
    tool === null ? [] : [[name, tool] as const]
  );
}

async function memoryTools(name: string, caller: Caller) {
  const { default: memory } = loadedFile.parse(
    await import(
      /* @vite-ignore */ join(process.cwd(), `agent/memory/${name}.ts`)
    )
  );
  const { provider } = memoryDefinition.parse(memory);
  // SAFETY: a provider's `tools` reads the session and the scope, and these are both real.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- What a tool list reads.
  const tools = await provider.tools?.({
    abortSignal: new AbortController().signal,
    channel: { kind: "channel:eve", metadata: {} },
    session: { auth: caller, id: "session", turn: { id: "turn", sequence: 0 } },
    memory: {
      scope: { key: "key", namespace: "namespace", value: "value" },
      slot: "slot",
    },
  } as never);
  return Object.entries(z.record(z.string(), toolDefinition).parse(tools)).map(
    ([tool, definition]) => [`${name}__${tool}`, definition] as const
  );
}

/** The root's tools and memory tools for one caller, as their files resolve. */
async function rootToolsFor(caller: Caller) {
  const files = readdirSync("agent/tools").filter((file) =>
    file.endsWith(".ts")
  );
  const [tools, memory] = await Promise.all([
    Promise.all(files.map((file) => toolsIn(`agent/tools/${file}`, caller))),
    Promise.all(
      ["personal_info", "profile", "workstreams"].map((name) =>
        memoryTools(name, caller)
      )
    ),
  ]);
  return Object.fromEntries([...tools.flat(), ...memory.flat()]);
}

/** The root's system instructions for one caller. A user instruction joins the conversation. */
async function systemInstructionsFor(caller: Caller) {
  const files = readdirSync("agent/instructions")
    .filter((file) => file.endsWith(".ts"))
    .toSorted();
  const parts = await Promise.all(
    files.map(async (file) => {
      const loaded = loadedFile.parse(
        await import(
          /* @vite-ignore */ join(process.cwd(), "agent/instructions", file)
        )
      );
      const parsed = instructionsDefinition.safeParse(
        await resolved(loaded, caller)
      );
      return parsed.success && parsed.data.role !== "user"
        ? [parsed.data.content]
        : [];
    })
  );
  return parts.flat().join("\n\n");
}

/** The fixed part of a person's tools turn in a market, in tokens, as the guard counts it. */
export async function fixedTokensOfTurn(market: string) {
  const caller = personTurn(market);
  const { estimateRequestEnvelope } = envelopeEstimate.parse(
    await import(
      /* @vite-ignore */ join(
        dirname(createRequire(import.meta.url).resolve("eve/package.json")),
        "dist/src/harness/request-envelope.js"
      )
    )
  );
  // The caller's mocks of the framework's two modules settle here, one at a time, before the
  // files below load side by side (DEP10). Vitest 5 keeps a mocked module's placeholder and its
  // original on one module record, and in a run's later files the original comes from a snapshot
  // at once, so a factory's `importOriginal` racing another file's import of the same module read
  // the placeholder and handed back an empty module: `defineTool` was missing, at random, after
  // `evals/provenance` had run in the same worker. A settled mock is served from its own record.
  await import("eve/tools");
  await import("eve/instructions");
  const [instructions, tools] = await Promise.all([
    systemInstructionsFor(caller),
    rootToolsFor(caller),
  ]);
  return {
    tokens: await estimateRequestEnvelope({
      instructions,
      messages: [],
      history: [],
      tools,
    }),
    tools: Object.keys(tools).length,
  };
}
