/**
 * Every tool a model can hold, as the framework gets it, against the four things it has to pass
 * through. So this walks the folders and the memory providers rather than a list somebody keeps,
 * the root's and every declared subagent's, and a new tool lands here without anyone having to
 * remember. The tools the framework adds on its own are read from the installed version's own
 * list, so an upgrade that adds one cannot slip it onto an agent unseen. Its approval is asked the
 * way the framework asks it. What the ledger, the trace and the cost ledger do with a tool's call
 * is proved beside the route model in `tests/audit/observability.test.ts`, by name for every
 * irreversible tool, and on a real server in `pnpm test:e2e-sim`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { SessionContext } from "eve/context";
import type * as EveInstructions from "eve/instructions";
import type {
  MemoryProvider,
  MemoryScopeContext,
  MemoryScopeDefinition,
} from "eve/memory";
import { fileMemory, inMemory } from "eve/memory/file";
import type * as EveTools from "eve/tools";
import type { Approval } from "eve/tools/approval";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import rootAgent from "@agent/agent";
import controlPlane from "@config/control-plane";
import * as routeTables from "@config/models";
import { adapterRegistry } from "@compose/registry";
import { toolEntryOf } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import { workerKinds } from "@core/orchestration/kinds";
import { connectorProviders, crmProviders } from "@core/ports/connector";
import { readParkedTool } from "@core/turn/tool-results";
import { deferredTools, defersTool } from "@core/turn/deferred-tools";
import { deferredToolLoading } from "@config/settings";
import { profileMemoryCap } from "@core/memory/cap";
import { recallText } from "@core/memory/recall";
import { seedPrompts } from "@tests/helpers/prompts";
import { memoryEntries } from "@core/rights/memory";
import type * as Connectors from "@db/services/connectors";
import type * as UserProfiles from "@db/services/user-profile";
import type * as Workstreams from "@db/services/workstreams";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import type * as ToolScope from "@agent/lib/tool-scope";
import type * as TeamCalls from "@agent/lib/teams/calls";
import type * as TeamKits from "@agent/lib/teams/kits";
import type * as TurnTools from "@agent/lib/turn-tools";
import type * as Verticals from "@agent/lib/bookings/verticals";
import { grantHolds, turnToolGrant } from "@agent/lib/turn-tools";
import { mailboxOffers } from "@agent/lib/work/mailbox";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";
import { narrowerFirst } from "@agent/lib/rights/erase-scope";
import {
  stringsOfJson,
  unaccountedWords,
  unusedLines,
} from "@tests/helpers/model-words";
import { buildTurnContext, routinesNote } from "@tests/helpers/turn-notes";

// No database here. A read that cannot connect fails at once on a closed port, rather than after a
// connection timeout on a far host, and a tool file's definition reads both alike: what cannot be
// read is offered (decision IC2), so each route is counted at its fullest.
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(definition: T) => definition,
}));
vi.mock("eve/instructions", async (importOriginal) => ({
  ...(await importOriginal<typeof EveInstructions>()),
  defineDynamic: <T>(definition: T) => definition,
}));

/**
 * What the reads that decide a call's tools say (IC2, TOOL-OFFER). Left unset, each is its real
 * read, which fails on the closed port and so offers everything: each route counted at its fullest.
 * The words' check below sets them, to read each state a person can be in.
 */
interface Reads {
  /** IC2's reads say nothing is carried, kept or set up: a fresh chat. */
  fresh: boolean;
  /** The providers they have a row at. */
  rows: readonly string[] | undefined;
  /** What our client cannot ask a vendor for yet. */
  unaskable: readonly string[] | undefined;
  /**
   * Field round 2 (F2X3): they hold what each follow-up tool acts on (an order, an appointment, a
   * followed order, tickets), a partner books there, teams are on and a browser drives a seller's
   * checkout. Those reads fail toward no, as trips' and circles' do, so a route is counted without
   * them; this is set only while every tool a person could ever hold is collected for the checks.
   */
  held?: boolean;
}

const reads = vi.hoisted(() => {
  const real: Reads = { fresh: false, rows: undefined, unaskable: undefined };
  return real;
});
vi.mock("@db/services/connectors", async (importOriginal) => {
  const actual = await importOriginal<typeof Connectors>();
  return {
    ...actual,
    connectedProvidersOf: (userId: string) =>
      reads.rows === undefined
        ? actual.connectedProvidersOf(userId)
        : Promise.resolve([...reads.rows]),
  };
});
/** Words of this many letters in Devanagari, three bytes a letter, as Hindi is written. */
function devanagari(letters: number) {
  return "प्रिया का पता ".repeat(Math.ceil(letters / 14)).slice(0, letters);
}

/**
 * What the open-work index and their personal details hold at their caps, for the room count
 * (MEM-CAP, XI2): every field at its schema's limit, in Devanagari, which costs three bytes a
 * letter. Only those two reads answer here; everything else of theirs is as it is.
 */
const atTheCap = vi.hoisted(() => {
  return {
    workstreams: {
      items: Array.from({ length: 8 }, (_, at) => ({
        id: `${"w".repeat(76)}-${String(at).padStart(3, "0")}`,
        revision: 999_999,
        title: devanagari(100),
        objective: devanagari(500),
        status: "waiting" as const,
        nextStep: devanagari(300),
      })),
      hasMore: true,
    },
    profile: {
      addressLine1: devanagari(300),
      addressLine2: devanagari(300),
      city: devanagari(200),
      countryCode: "IN",
      dateOfBirth: "1990-01-31",
      email: `${"a".repeat(64)}@${"b".repeat(251)}.in`,
      firstName: devanagari(200),
      lastName: devanagari(200),
      phone: devanagari(100),
      postalCode: devanagari(100),
      region: devanagari(200),
    },
  };
});
vi.mock("@db/services/workstreams", async (importOriginal) => ({
  ...(await importOriginal<typeof Workstreams>()),
  recallWorkstreams: () => Promise.resolve(atTheCap.workstreams),
}));
vi.mock("@db/services/user-profile", async (importOriginal) => ({
  ...(await importOriginal<typeof UserProfiles>()),
  readUserProfile: () => Promise.resolve(atTheCap.profile),
}));
vi.mock("@agent/lib/tool-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof ToolScope>();
  return {
    ...actual,
    holdsOrUnknown: (read: () => Promise<boolean>) =>
      reads.fresh ? Promise.resolve(false) : actual.holdsOrUnknown(read),
    holdsAnyOf: (...input: Parameters<typeof actual.holdsAnyOf>) =>
      reads.held === true ? Promise.resolve(true) : actual.holdsAnyOf(...input),
    // A provider's further tools read the rows as `holdsAnyOf` does (B2L4), so they are held as
    // its follow-ups are while every tool a person could hold is collected.
    resolveKnownConnectedTools: (
      ...input: Parameters<typeof actual.resolveKnownConnectedTools>
    ) =>
      reads.held === true
        ? actual.resolveConnectedTools(...input)
        : actual.resolveKnownConnectedTools(...input),
    unaskableAbilities: (
      ...input: Parameters<typeof actual.unaskableAbilities>
    ) =>
      reads.unaskable === undefined
        ? actual.unaskableAbilities(...input)
        : Promise.resolve(new Set(reads.unaskable)),
  };
});

vi.mock("@agent/lib/teams/kits", async (importOriginal) => {
  const actual = await importOriginal<typeof TeamKits>();
  return {
    ...actual,
    teamsOn: (market: string) => reads.held === true || actual.teamsOn(market),
  };
});
// A tool behind a switch that is off for this market is offered to whoever holds everything, so
// its approval is walked too (decision MFI3).
vi.mock("@agent/lib/turn-tools", async (importOriginal) => {
  const actual = await importOriginal<typeof TurnTools>();
  return {
    ...actual,
    withSwitchOn: (...input: Parameters<typeof actual.withSwitchOn>) =>
      reads.held === true ? input[1] : actual.withSwitchOn(...input),
  };
});
vi.mock("@agent/lib/teams/calls", async (importOriginal) => {
  const actual = await importOriginal<typeof TeamCalls>();
  return {
    ...actual,
    callDigestsOn: (market: string) =>
      reads.held === true || actual.callDigestsOn(market),
  };
});
vi.mock("@agent/lib/bookings/verticals", async (importOriginal) => {
  const actual = await importOriginal<typeof Verticals>();
  return {
    ...actual,
    ticketHandsHere: () => reads.held === true || actual.ticketHandsHere(),
  };
});

/** A person's own turn, on a route triage picked, as the channel hands it to the framework. */
function turnAuth(
  route: "chat" | "tools" | "work",
  extra: {
    readonly inGroup?: boolean;
    readonly crisis?: boolean;
    readonly personalMemory?: "on" | "off";
  } = {}
) {
  return {
    current: messagingAuth({
      userId: "user-1",
      channel: "telegram",
      conversationId: "conversation-1",
      conversation: { channel: "telegram", conversationId: "chat-1" },
      market: "us",
      route,
      turnKey: "turn-1",
      inboundId: 1n,
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
      ...extra,
    }),
    initiator: null,
  };
}

/** Any caller a session can have: a person's turn, a worker or a routine. */
type SessionAuth = SessionContext["session"]["auth"];

const auth = turnAuth("tools");

const loadedFile = z.looseObject({ default: z.unknown() });

const toolDefinition = z.looseObject({
  description: z.string(),
  approval: z.custom<Approval<never>>().optional(),
  inputSchema: z.unknown().optional(),
});

/** Every `pattern` in a JSON Schema, however deep, as the schema states it. */
function patternsIn(schema: z.core.JSONSchema.BaseSchema): string[] {
  return [
    ...JSON.stringify(schema).matchAll(/"pattern":("(?:[^"\\]|\\.)*")/gu),
  ].map(([, quoted]) => z.string().parse(JSON.parse(quoted ?? '""')));
}

/** What a default export in a tool file is, with no opinion about its shape until it is read. */
async function toolsIn(
  file: string,
  fallbackName: string,
  caller: SessionAuth = auth
): Promise<readonly (readonly [string, z.infer<typeof toolDefinition>])[]> {
  const { default: definition } = loadedFile.parse(
    await import(/* @vite-ignore */ join(process.cwd(), file))
  );
  const single = toolDefinition.safeParse(definition);
  if (single.success) return [[fallbackName, single.data]];
  if (!z.instanceof(Function).safeParse(definition).success) return [];
  const resolved: unknown = await evaluateDynamic(
    // SAFETY: the mock above makes a dynamic definition its own resolver, which this calls.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- eve keeps the sentinel opaque.
    definition as never,
    dynamicContextFor({ auth: caller })
  );
  const map = z.record(z.string(), z.unknown()).safeParse(resolved);
  if (!map.success) return [];
  return Object.entries(map.data).flatMap(([name, value]) => {
    const tool = toolDefinition.safeParse(value);
    return tool.success ? [[name, tool.data] as const] : [];
  });
}

/** The framework's own estimate of what a request carries besides the conversation. */
const envelopeEstimate = z.looseObject({
  estimateRequestEnvelope: z.custom<
    (input: {
      readonly instructions: string;
      readonly messages: readonly {
        readonly role: string;
        readonly content: string;
      }[];
      readonly history: readonly never[];
      readonly tools: Readonly<Record<string, z.infer<typeof toolDefinition>>>;
    }) => Promise<number>
  >((value) => value instanceof Function),
});

const memoryDefinition = z.looseObject({
  provider: z.custom<MemoryProvider>(),
});

/** A memory provider's tools, as the framework names them. */
async function memoryTools(name: string, caller: SessionAuth = auth) {
  const { default: memory } = loadedFile.parse(
    await import(
      /* @vite-ignore */ join(process.cwd(), `agent/memory/${name}.ts`)
    )
  );
  const { provider } = memoryDefinition.parse(memory);
  const context = {
    abortSignal: new AbortController().signal,
    channel: { kind: "channel:eve", metadata: {} },
    session: { auth: caller, id: "session", turn: { id: "turn", sequence: 0 } },
    memory: {
      scope: { key: "key", namespace: "namespace", value: "value" },
      slot: "slot",
    },
  };
  // SAFETY: a provider's `tools` reads the session and the scope, and these are both real.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- What a tool list reads.
  const tools = await provider.tools?.(context as never);
  const map = z.record(z.string(), toolDefinition).parse(tools);
  return Object.entries(map).map(
    ([tool, definition]) => [`${name}__${tool}`, definition] as const
  );
}

/**
 * The root agent, and every subagent at any depth, by the folder its `agent.ts` is authored in: a
 * subagent's own subagents too, such as the code agent's item agent.
 */
const agentFolders = readdirSync("agent", { recursive: true, encoding: "utf8" })
  .filter((path) => path === "agent.ts" || path.endsWith("/agent.ts"))
  .map((path) => (path === "agent.ts" ? "agent" : `agent/${dirname(path)}`))
  .toSorted();

/** Every folder of tools an agent of ours holds. */
const toolFolders = agentFolders
  .map((folder) => `${folder}/tools`)
  .filter((folder) => existsSync(folder));

/** The tool slots a part of the framework's source list registers. */
function toolSlotsIn(source: string) {
  return [...source.matchAll(/logicalPath:`tools\/([a-z_]+)\.ts`/gu)].map(
    ([, name]) => name ?? ""
  );
}

/**
 * The tools the installed framework gives an agent that names none of its own in their place, as
 * its own source list registers them: those it gives every agent, and those only the root gets.
 */
function frameworkDefaults() {
  const require = createRequire(import.meta.url);
  const registry = readFileSync(
    join(
      dirname(require.resolve("eve/package.json")),
      "dist/src/framework/sources/registry.js"
    ),
    "utf8"
  );
  const [everyAgent = "", rootOnly = ""] = registry.split("eve:root-defaults");
  return {
    everyAgent: toolSlotsIn(everyAgent),
    rootOnly: toolSlotsIn(rootOnly),
  };
}

const offered = new Map<string, z.infer<typeof toolDefinition>>();

/** The same tools, by the folder of the agent that holds them. */
const offeredBy = new Map<
  string,
  Map<string, z.infer<typeof toolDefinition>>
>();

/**
 * A name two tools of one agent both claim. Since Eve 1.0.0-rc.3 a dynamic tool no longer takes a
 * static tool's name: the first keeps it and the other is dropped with a logged error.
 */
const heldTwice: string[] = [];

/**
 * The room a person's turn must keep under the compaction line, past its tools and its system
 * text: a summary, the recent turns the framework keeps (at most 20,000 tokens), the turn's own
 * notes and the message (decision XI2), with room to grow. Counted per route (decision EQ91) it is
 * 35,000, the EQ round's requirement 26: tool schemas name their string formats without zod's
 * regexes, 7,936 fewer tokens on every route, and the net is 95,000 on the smallest coordinator
 * window, inside XI2's 80,000 to 100,000 (decision EQ77). Each route had about 39,400 left then.
 */
const leastRoom = 35_000;

/**
 * The room a turn needs to work at all, whatever it recalls: a summary, the recent turns the
 * framework keeps (at most 20,000 tokens) and the message (decision XI2), counted per route as
 * EQ91 first held it. Below this a turn compacts on every message, and past the line it fails.
 */
const workingRoom = 24_000;

/**
 * The framework's own `eve__search` and `eve__tool`, which a call holding a deferred tool carries:
 * about 350 tokens as eve 1.0.0-rc.8 words them, held at an upper bound (decision CSP2).
 */
const catalogToolsAtMost = 800;

/** Every route a person's turn takes, as the channel hands it to the framework. */
const personTurns = [
  // The reply route sends no tools, but a re-run on the tools route uses this same list.
  ["a chat turn", turnAuth("chat")],
  ["a tools turn", turnAuth("tools")],
  ["a work turn", turnAuth("work")],
  ["a group turn", turnAuth("tools", { inGroup: true })],
  ["a turn in a crisis pause", turnAuth("chat", { crisis: true })],
  [
    "a turn without personal memory",
    turnAuth("tools", { personalMemory: "off" }),
  ],
] as const;

const instructionsDefinition = z.looseObject({
  content: z.string(),
  role: z.enum(["system", "user"]).optional(),
});

/**
 * The root's system instructions for one caller, as its files resolve. A user instruction joins
 * the conversation instead, so it is part of the turns kept, not of what is fixed.
 */
async function systemInstructionsFor(
  caller: SessionAuth,
  among: (file: string) => boolean = () => true
) {
  const files = readdirSync("agent/instructions")
    .filter((file) => file.endsWith(".ts") && among(file))
    .toSorted();
  const resolved = await Promise.all(
    files.map(async (file) => {
      const { default: definition } = loadedFile.parse(
        await import(
          /* @vite-ignore */ join(process.cwd(), "agent/instructions", file)
        )
      );
      const value: unknown = z.instanceof(Function).safeParse(definition)
        .success
        ? await evaluateDynamic(
            // SAFETY: the mock above makes a dynamic definition its own resolver.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- eve keeps the sentinel opaque.
            definition as never,
            dynamicContextFor({ auth: caller })
          )
        : definition;
      const parsed = instructionsDefinition.safeParse(value);
      return parsed.success && parsed.data.role !== "user"
        ? [parsed.data.content]
        : [];
    })
  );
  return resolved.flat();
}

/** The root's tools and memory tools for one caller, as their files resolve. */
async function rootToolsFor(caller: SessionAuth) {
  const [tools, memory] = await Promise.all([
    Promise.all(
      readdirSync("agent/tools")
        .filter((file) => file.endsWith(".ts"))
        .map((file) =>
          toolsIn(`agent/tools/${file}`, file.replace(/\.ts$/u, ""), caller)
        )
    ),
    Promise.all(
      ["personal_info", "profile", "workstreams"].map((name) =>
        memoryTools(name, caller)
      )
    ),
  ]);
  return Object.fromEntries([...tools.flat(), ...memory.flat()]);
}

/**
 * Their document as the framework keeps it at our cap (`profileMemoryCap`, MEM-CAP): filled by the
 * framework's own save until it refuses, a line a kind in turn, in Devanagari, then read as a turn
 * recalls it, so every section's heading is in it.
 */
async function profileDocumentAtTheCap() {
  const backend = inMemory();
  const key = "the-cap";
  const signal = new AbortController().signal;
  const tools = await fileMemory({
    backend,
    maxCharacters: profileMemoryCap,
  }).tools?.(
    // SAFETY: the framework's tools read only the scope's key and the slot.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A tools context in part.
    { memory: { scope: { key }, slot: "profile" } } as never
  );
  const save = tools?.save_memory;
  if (!save) throw new Error("The framework's memory saves nothing.");
  const kinds = ["", "[rule] ", "[inferred] "];
  for (let line = 0; line < 400; line += 1) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each save sees the one before it.
      await save.execute(
        {
          text: `${kinds[line % kinds.length] ?? ""}${devanagari(60)} ${String(line)}`,
        },
        toolContextFor()
      );
    } catch {
      break;
    }
  }
  const document = await backend.read({ key, signal });
  return recallText(seedPrompts, memoryEntries(document?.content ?? "")).text;
}

/**
 * What a turn recalls at every memory slot's cap, for this caller: their document, the open-work
 * index and their personal details, each as its slot recalls it, where the slot is on for them.
 * The framework recalls these outside the history a compaction shortens, so they are fixed.
 */
async function memoryAtItsCaps(caller: SessionAuth) {
  const slots = await Promise.all(
    ["personal_info", "profile", "workstreams"].map(async (slot) => {
      const { default: memory } = loadedFile.parse(
        await import(
          /* @vite-ignore */ join(process.cwd(), `agent/memory/${slot}.ts`)
        )
      );
      const context: MemoryScopeContext = {
        abortSignal: new AbortController().signal,
        channel: { kind: "channel:eve", metadata: {} },
        session: { auth: caller, id: "session" },
      };
      const scope = await memoryScope.parse(memory).scope?.(context);
      if (scope === null) return [];
      if (slot === "profile") return [await profileDocumentAtTheCap()];
      const { provider } = memoryDefinition.parse(memory);
      const recalling = {
        ...context,
        memory: {
          scope: {
            key: "key",
            namespace: "namespace",
            value: accessScopeForUser("better-auth:user-1").workspaceId,
          },
          slot,
        },
      };
      // SAFETY: a recall reads the session, the slot's scope and the signal, all real here.
      const recalled = await provider.recall["turn.started"](
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- What a recall reads.
        recalling as never
      );
      // A recalled message's words are the door's brand, the very string at run time (PRG256).
      return (recalled?.messages ?? []).map(({ content }) =>
        z.string().parse(content)
      );
    })
  ).then((each) =>
    each.flatMap((contents, at) =>
      contents.map((content) => ({
        slot: ["personal_info", "profile", "workstreams"][at] ?? "",
        content,
      }))
    )
  );
  return slots;
}

/** The installed framework's own count of what a request carries besides the conversation. */
async function frameworkCount() {
  const { estimateRequestEnvelope } = envelopeEstimate.parse(
    await import(
      /* @vite-ignore */ join(
        dirname(createRequire(import.meta.url).resolve("eve/package.json")),
        "dist/src/harness/request-envelope.js"
      )
    )
  );
  return (tools: Readonly<Record<string, z.infer<typeof toolDefinition>>>) =>
    estimateRequestEnvelope({
      instructions: "",
      messages: [],
      history: [],
      tools,
    });
}

/** A memory slot's scope for a call: none turns the slot off, tools and all, as the framework does. */
const memoryScope = z.looseObject({
  scope: z
    .custom<Exclude<MemoryScopeDefinition, string | null>>(
      (value) => value instanceof Function
    )
    .optional(),
});

/** A memory slot's tools for any call: none where its scope is off or it offers none. */
async function slotTools(name: string, caller: SessionAuth) {
  const { default: memory } = loadedFile.parse(
    await import(
      /* @vite-ignore */ join(process.cwd(), `agent/memory/${name}.ts`)
    )
  );
  const scope = await memoryScope.parse(memory).scope?.({
    abortSignal: new AbortController().signal,
    channel: { kind: "channel:eve", metadata: {} },
    session: { auth: caller, id: "session" },
  });
  if (scope === null) return [];
  const { provider } = memoryDefinition.parse(memory);
  const context = {
    abortSignal: new AbortController().signal,
    channel: { kind: "channel:eve", metadata: {} },
    session: { auth: caller, id: "session", turn: { id: "turn", sequence: 0 } },
    memory: {
      scope: { key: "key", namespace: "namespace", value: "value" },
      slot: "slot",
    },
  };
  // SAFETY: a provider's `tools` reads the session and the scope, and these are both real.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- What a tool list reads.
  const tools = await provider.tools?.(context as never);
  const map = z
    .record(z.string(), toolDefinition)
    .nullable()
    .parse(tools ?? null);
  return Object.entries(map ?? {}).map(
    ([tool, definition]) => [`${name}__${tool}`, definition] as const
  );
}

/** The tools one call holds, as the wire carries them, each with the file it is written in. */
async function heldBy(caller: SessionAuth) {
  const grant = turnToolGrant(caller);
  const [tools, memory] = await Promise.all([
    Promise.all(
      readdirSync("agent/tools")
        .filter((file) => file.endsWith(".ts"))
        .map(async (file) =>
          (
            await toolsIn(
              `agent/tools/${file}`,
              file.replace(/\.ts$/u, ""),
              caller
            )
          ).map(
            ([name, tool]) =>
              [name, { tool, file: `agent/tools/${file}` }] as const
          )
        )
    ),
    Promise.all(
      ["personal_info", "profile", "workstreams"].map(async (slot) =>
        (await slotTools(slot, caller)).map(
          ([name, tool]) =>
            [name, { tool, file: `agent/memory/${slot}.ts` }] as const
        )
      )
    ),
  ]);
  return new Map<
    string,
    { readonly tool: z.infer<typeof toolDefinition>; readonly file: string }
  >(
    [...tools.flat(), ...memory.flat()].filter(([name]) =>
      grantHolds(grant, name)
    )
  );
}

/**
 * A word that reads as a tool's name: snake_case, or kebab-case that starts as a family of our tools
 * does (`gmail-`, `monitors-`). Not a path, an address, a file or a call (`a/b`, `x.ts`, `f(`).
 */
const namedLikeATool =
  /(?<![A-Za-z0-9_\-.:/@$])([a-z][a-z0-9]*(?:[_-][a-z0-9]+)+)(?![A-Za-z0-9_\-(/@]|\.[A-Za-z0-9])/gu;

/** A JSON Schema as a tool hands it over, read as the JSON it is. */
const jsonSchema = z.json();
type JsonSchema = z.infer<typeof jsonSchema>;

/** A tool's JSON Schema for its input, as the model is shown it. */
function inputSchemaOf(tool: z.infer<typeof toolDefinition>) {
  return tool.inputSchema instanceof z.ZodType
    ? jsonSchema.parse(
        z.toJSONSchema(tool.inputSchema, {
          io: "input",
          unrepresentable: "any",
        })
      )
    : null;
}

/** An object in a JSON Schema, and a list of them. */
const schemaNode = z.record(z.string(), jsonSchema);
const schemaList = z.array(jsonSchema);

/** A value of a schema as a word: a string as it is, anything else as JSON writes it. */
function wordOf(value: JsonSchema) {
  const said = z.string().safeParse(value);
  return said.success ? said.data : JSON.stringify(value);
}

/** Every property name, enum value and constant in a JSON Schema, however deep. */
function schemaWordsIn(schema: JsonSchema, into: Set<string>) {
  const list = schemaList.safeParse(schema);
  if (list.success) {
    for (const each of list.data) schemaWordsIn(each, into);
    return;
  }
  const node = schemaNode.safeParse(schema);
  if (!node.success) return;
  const { properties, enum: values, const: constant } = node.data;
  for (const key of Object.keys(schemaNode.safeParse(properties).data ?? {})) {
    into.add(key);
  }
  for (const value of schemaList.safeParse(values).data ?? []) {
    into.add(wordOf(value));
  }
  if (constant !== undefined) into.add(wordOf(constant));
  for (const value of Object.values(node.data)) schemaWordsIn(value, into);
}

/** A tool's own words as the model reads them: its description and each of its schema's. */
function wordsOf(tool: z.infer<typeof toolDefinition>): readonly string[] {
  const descriptions: string[] = [tool.description];
  const walk = (schema: JsonSchema): void => {
    const list = schemaList.safeParse(schema);
    if (list.success) {
      for (const each of list.data) walk(each);
      return;
    }
    const node = schemaNode.safeParse(schema);
    if (!node.success) return;
    const said = z.string().safeParse(node.data.description);
    if (said.success) descriptions.push(said.data);
    for (const value of Object.values(node.data)) walk(value);
  };
  walk(inputSchemaOf(tool));
  return descriptions;
}

/**
 * The snake_case keys our own code writes into what it hands a model, a result's fields such as
 * `bookable_here` or `fine_print`, from every production file of the agent and of core. A word that
 * is one of these is data a model reads, not a tool's name.
 */
function keysOurCodeWrites() {
  const sources = ["agent", "core"].flatMap((root) =>
    readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter(
        (path) =>
          path.endsWith(".ts") &&
          !path.endsWith(".test.ts") &&
          !path.split("/").includes("tests")
      )
      .map((path) => `${root}/${path}`)
  );
  return new Set(
    sources.flatMap((file) =>
      [
        ...readFileSync(file, "utf8").matchAll(
          /(?:^|[\s{,(])["']?([a-z][a-z0-9]*(?:_[a-z0-9]+)+)["']?\s*:/gmu
        ),
      ].map(([, key]) => key ?? "")
    )
  );
}

beforeAll(async () => {
  const byFolder = await Promise.all(
    toolFolders.map(async (directory) =>
      (
        await Promise.all(
          readdirSync(directory)
            .filter((file) => file.endsWith(".ts"))
            .map((file) =>
              toolsIn(`${directory}/${file}`, file.replace(/\.ts$/u, ""))
            )
        )
      ).flat()
    )
  );
  // The memory providers are the root's.
  const memory = (
    await Promise.all(
      ["personal_info", "profile", "workstreams"].map((name) =>
        memoryTools(name)
      )
    )
  ).flat();
  for (const [at, tools] of byFolder.entries()) {
    const folder = toolFolders[at] ?? "";
    const names = [...tools, ...(folder === "agent/tools" ? memory : [])].map(
      ([name]) => name
    );
    heldTwice.push(
      ...names
        .filter((name, index) => names.indexOf(name) !== index)
        .map((name) => `${folder}: ${name}`)
    );
  }
  for (const [at, tools] of byFolder.entries()) {
    offeredBy.set(toolFolders[at] ?? "", new Map(tools));
  }
  for (const [name, tool] of [...byFolder.flat(), ...memory]) {
    offered.set(name, tool);
  }
  // And every tool a person who holds everything is offered (F2X3), so each is checked too.
  reads.held = true;
  const whenHeld = await Promise.all(
    readdirSync("agent/tools")
      .filter((file) => file.endsWith(".ts"))
      .map((file) => toolsIn(`agent/tools/${file}`, file.replace(/\.ts$/u, "")))
  );
  reads.held = false;
  for (const [name, tool] of whenHeld.flat()) {
    if (!offered.has(name)) offered.set(name, tool);
    if (!offeredBy.get("agent/tools")?.has(name)) {
      offeredBy.get("agent/tools")?.set(name, tool);
    }
  }
  // Loading every tool file loads most of the agent, far past the hook's 10 s default on a loaded
  // machine (XI4); with the database on a closed port it is seconds. What it checks is unchanged.
}, 240_000);

describe("every tool a model can hold", () => {
  it("is looked for in every agent's folder, the root's and each subagent's", () => {
    // Found by walking `agent` for every `agent.ts`, so the next subagent is walked without being named here.
    // One with no tools of its own still gets the framework's, which the next case reads.
    expect(toolFolders).toEqual(
      expect.arrayContaining([
        "agent/tools",
        "agent/subagents/browser-agent/tools",
        "agent/subagents/code-agent/subagents/item-agent/tools",
      ])
    );
  });

  it("includes none the framework adds on its own: each is switched off, or a file walked here takes its place", () => {
    const defaults = frameworkDefaults();
    // So a change in how the framework lists them cannot make this pass by finding none.
    expect(defaults.everyAgent).toEqual(
      expect.arrayContaining(["bash", "read_file", "write_file", "edit_file"])
    );
    expect(defaults.rootOnly).toContain("agent");
    const unaccounted = agentFolders.flatMap((folder) => {
      const definition = readFileSync(`${folder}/agent.ts`, "utf8");
      // Only a static definition can say this: eve refuses it from a dynamic subagent's.
      const allOff =
        /\bdefaultTools: false\b/u.test(definition) &&
        !/export default defineDynamic\(/u.test(definition);
      if (allOff) return [];
      const theirs = [
        ...defaults.everyAgent,
        ...(folder === "agent" ? defaults.rootOnly : []),
      ];
      return theirs
        .filter((name) => !existsSync(`${folder}/tools/${name}.ts`))
        .map((name) => `${folder}: ${name}`);
    });
    expect(unaccounted).toEqual([]);
  });

  it("has a name no other tool of the same agent claims, so none is dropped for it", () => {
    expect(heldTwice).toEqual([]);
  });

  /**
   * What each route a person's turn takes holds fixed against the compaction line, as the installed
   * framework counts it, and the room it leaves; with memory at its caps when asked.
   */
  async function roomOnEveryRoute(
    withMemory: boolean,
    {
      deferred = false,
      reached = new Set<string>(),
    }: {
      readonly deferred?: boolean;
      /** The rare tools a session has brought back onto its list (R3CY9). */
      readonly reached?: ReadonlySet<string>;
    } = {}
  ) {
    const { estimateRequestEnvelope } = envelopeEstimate.parse(
      await import(
        /* @vite-ignore */ join(
          dirname(createRequire(import.meta.url).resolve("eve/package.json")),
          "dist/src/harness/request-envelope.js"
        )
      )
    );
    const smallestWindow = Math.min(
      ...Object.values(routeTables).flatMap((table) =>
        "coordinator" in table && table.coordinator.contextWindowTokens
          ? [table.coordinator.contextWindowTokens]
          : []
      )
    );
    expect(smallestWindow).toBeGreaterThanOrEqual(1_000_000);
    const line = Math.floor(smallestWindow * rootAgent.compaction.threshold);
    const tokensOf = async (contents: readonly string[]) =>
      (await estimateRequestEnvelope({
        instructions: "",
        messages: contents.map((content) => ({ role: "user", content })),
        history: [],
        tools: {},
      })) -
      (await estimateRequestEnvelope({
        instructions: "",
        messages: [],
        history: [],
        tools: {},
      }));
    const counted = await Promise.all(
      personTurns.map(async ([turn, caller]) => {
        const [instructions, tools, recalled] = await Promise.all([
          systemInstructionsFor(caller),
          rootToolsFor(caller),
          withMemory ? memoryAtItsCaps(caller) : [],
        ]);
        // Where deferred loading is on (the founders' status, FD1), a person's own turn leaves
        // the rare tools to the framework's catalog, which leaves them out of the tool list it
        // counts and adds `eve__search` and `eve__tool` (decision CSP2), held here at an upper
        // bound. A group's turn and a crisis pause hold their own few, as `resolveModeTools` keeps.
        const defers = deferred && turnToolGrant(caller).only === undefined;
        const listed = defers
          ? Object.fromEntries(
              Object.entries(tools).filter(
                ([name]) =>
                  !defersTool({
                    name,
                    effectClass: toolEntryOf(controlPlane, name)?.effectClass,
                    reachedThisSession: reached,
                  })
              )
            )
          : tools;
        const fixed: number =
          (await estimateRequestEnvelope({
            instructions: instructions.join("\n\n"),
            messages: recalled.map(({ content }) => ({
              role: "user",
              content,
            })),
            history: [],
            tools: listed,
          })) + (defers && listed !== tools ? catalogToolsAtMost : 0);
        // What each slot at its cap takes, so a miss says where the room went.
        const memory = Object.fromEntries(
          await Promise.all(
            [...new Set(recalled.map(({ slot }) => slot))].map(
              async (slot) =>
                [
                  slot,
                  await tokensOf(
                    recalled
                      .filter((each) => each.slot === slot)
                      .map(({ content }) => content)
                  ),
                ] as const
            )
          )
        );
        return { turn, fixed, memory, room: line - fixed };
      })
    );
    expect(counted.map(({ turn }) => turn)).toEqual(
      personTurns.map(([turn]) => turn)
    );
    return counted;
  }

  it("leaves every turn room under the compaction safety net, counted as the framework counts it", async () => {
    // The framework counts every tool and system instruction a call's definitions resolve to
    // against `compaction.threshold`, whatever the route model then leaves off the wire, so a turn
    // whose fixed part alone passes the line fails with COMPACTION_FAILED (wave 9's P0, decision
    // XI2). Each route a person's turn takes is counted as the installed version resolves it, with
    // its own estimate, on the smallest window a coordinator route has (decision EQ91). What is
    // left has to hold a summary, the turns it keeps, the turn's own notes and the message.
    const counted = await roomOnEveryRoute(false);
    expect(counted.filter(({ room }) => room < leastRoom)).toEqual([]);
  }, 120_000);

  it("leaves a turn the room it needs to work with every memory slot at its cap, as a turn recalls it (MEM-CAP)", async () => {
    // What a turn recalls rides outside the history a compaction can shorten, so it is as fixed as
    // the tools: their document at the framework's cap (`profileMemoryCap`), the open-work index
    // at its eight items and their personal details at every field's limit, in Devanagari, three
    // bytes a letter. A change to any of the three, or to the tools, that leaves a turn less than
    // it needs to work fails here (decision B3X2).
    const counted = await roomOnEveryRoute(true);
    // The turns that hold the most recall all three, or none of this says anything.
    expect(
      counted
        .filter(({ memory }) => Object.keys(memory).length === 3)
        .map(({ turn }) => turn)
    ).toEqual(
      expect.arrayContaining(["a chat turn", "a tools turn", "a work turn"])
    );
    expect(counted.filter(({ room }) => room < workingRoom)).toEqual([]);
    // The open-work index is recalled at its own cap: its six newest items, each field clipped
    // (`openWorkIndex`, F71, decision CSP3). At eight items in full it took 5,183 tokens.
    expect(
      counted.filter(({ memory }) => (memory.workstreams ?? 0) > 1_800)
    ).toEqual([]);
  }, 120_000);

  // A known gap, recorded and never loosened: with every memory slot at its cap in Devanagari, a
  // chat, tools or work turn kept 30,205 of the 35,000 requirement 26 holds, the open-work index
  // the most of it (5,183 tokens; decisions CA8 and B3X2). The index is capped now (1,692 tokens,
  // CSP3), and a person's turn where deferred loading is on counts about 9,500 fewer tool tokens
  // (CSP2), which the case above holds over 35,000. With it off, as testers have it (FD1) and as
  // this counts, round 3c's tree keeps about 29,000. When it fits, this fails and becomes a plain
  // case.
  it("leaves requirement 26's room with every memory slot at its cap where deferred loading is on, the founders' status (F71, CSP2)", async () => {
    const counted = await roomOnEveryRoute(true, { deferred: true });
    // A person's own turns, each recalling all three, are the ones the catalog shortens.
    expect(
      counted
        .filter(({ memory }) => Object.keys(memory).length === 3)
        .map(({ turn }) => turn)
    ).toEqual(
      expect.arrayContaining(["a chat turn", "a tools turn", "a work turn"])
    );
    expect(counted.filter(({ room }) => room < leastRoom)).toEqual([]);
  }, 120_000);

  // A long session brings back what it reached for, and nothing bounded that: one that had reached
  // for every rare tool kept the testers' room with every slot full. It brings back its last
  // `bringBackAtMost` now, and the room holds with the largest of them back (R3CY9).
  it("leaves requirement 26's room where deferred loading is on with every slot full and the most a session brings back (R3CY9)", async () => {
    const { estimateRequestEnvelope } = envelopeEstimate.parse(
      await import(
        /* @vite-ignore */ join(
          dirname(createRequire(import.meta.url).resolve("eve/package.json")),
          "dist/src/harness/request-envelope.js"
        )
      )
    );
    const [, caller] =
      personTurns.find(([turn]) => turn === "a work turn") ?? [];
    if (!caller) throw new Error("No work turn.");
    const tools = await rootToolsFor(caller);
    const empty = await estimateRequestEnvelope({
      instructions: "",
      messages: [],
      history: [],
      tools: {},
    });
    const sized = await Promise.all(
      Object.entries(tools)
        .filter(([name]) => deferredTools.includes(name))
        .map(async ([name, tool]) => ({
          name,
          tokens:
            (await estimateRequestEnvelope({
              instructions: "",
              messages: [],
              history: [],
              tools: { [name]: tool },
            })) - empty,
        }))
    );
    const largest = new Set(
      sized
        .toSorted((one, two) => two.tokens - one.tokens)
        .slice(0, deferredToolLoading.bringBackAtMost)
        .map(({ name }) => name)
    );
    const counted = await roomOnEveryRoute(true, {
      deferred: true,
      reached: largest,
    });
    expect(counted.filter(({ room }) => room < leastRoom)).toEqual([]);
  }, 120_000);

  it.fails("leaves requirement 26's room with every memory slot at its cap (MEM-CAP)", async () => {
    const counted = await roomOnEveryRoute(true);
    expect(counted.filter(({ room }) => room < leastRoom)).toEqual([]);
  }, 120_000);

  it("was found, or none of this says anything", () => {
    expect([...offered.keys()]).toEqual(
      expect.arrayContaining([
        "web_search",
        "web_fetch",
        "run_browser",
        "gmail-send",
        "confirm_commitment",
        "delete_everything",
        "schedules-create",
        "fill_from_vault",
        "computer_action",
        "browser_snapshot",
        "personal_info__update",
        "workstreams__save",
      ])
    );
  });

  it("has a row in the table, which says what it needs and what it does", () => {
    const unlisted = [...offered.keys()].filter(
      (name) => !toolEntryOf(controlPlane, name)
    );
    expect(unlisted).toEqual([]);
  });
});

describe("a tool with an argument that matters", () => {
  it("has something that can stop it, because the table saying so stops nothing", () => {
    const open = [...offered.entries()]
      .filter(([name, tool]) => {
        // A star covers a whole provider, reads and all, and each of its writes is gated by name.
        const named = Object.keys(toolEntryOf(controlPlane, name)?.slots ?? {});
        return (
          named.some((field) => field !== "*") && tool.approval === undefined
        );
      })
      .map(([name]) => name);
    expect(open).toEqual([]);
  });
});

describe("a tool's arguments, as the model vendor gets them", () => {
  // Wave 8: `plan_errand` carried a sender's pattern with Unicode classes, which the vendor
  // refuses as no regex, and with it every turn that offered the tool.
  it("carry no pattern the vendor refuses, so no tool can fail every call it is offered on", () => {
    const refused = [...offered.entries()].flatMap(([name, tool]) => {
      if (!(tool.inputSchema instanceof z.ZodType)) return [];
      const json = z.toJSONSchema(tool.inputSchema, {
        io: "input",
        unrepresentable: "any",
      });
      return patternsIn(json)
        .filter((pattern) => /\\[pP]\{/u.test(pattern))
        .map((pattern) => `${name}: ${pattern}`);
    });
    expect(refused).toEqual([]);
  });
});

describe("an irreversible tool", () => {
  const irreversible = () =>
    [...offered.keys()].filter(
      (name) => toolEntryOf(controlPlane, name)?.effectClass === "irreversible"
    );

  it("is everything the table calls irreversible, so a row cannot name a tool nobody checks", () => {
    const named = Object.entries(controlPlane.tools)
      .filter(([, entry]) => entry.effectClass === "irreversible")
      .map(([name]) => name);
    expect(named.length).toBeGreaterThanOrEqual(6);
    expect(irreversible().toSorted()).toEqual(named.toSorted());
  });

  it("asks a person before it runs, every time, with no model and no standing rule in between", async () => {
    const asked = await Promise.all(
      irreversible().map(async (name) => {
        const approval = offered.get(name)?.approval;
        if (approval === undefined) return [name, "runs with no question"];
        const policy = "request" in approval ? approval.request : approval;
        const call = {
          session: { auth, id: "session" },
          toolName: name,
          toolInput: {},
          callId: "call-1",
          abortSignal: new AbortController().signal,
        };
        // SAFETY: an irreversible tool's policy asks whatever it is given.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- What a policy reads.
        return [name, await policy(call as never)];
      })
    );
    // The whole erase asks only where their own words ask for it (LPA5), read on the database this
    // test has none of: so it is refused here, and never runs without a person either way.
    expect(Object.fromEntries(asked)).toEqual(
      Object.fromEntries(
        irreversible().map((name) => [
          name,
          name === "delete_everything" ? narrowerFirst : "user-approval",
        ])
      )
    );
  });
});

describe("a file a tool hands the model", () => {
  /** Every source file an agent of ours is built from, its tools' and the code they share. */
  const agentSources = readdirSync("agent", {
    recursive: true,
    encoding: "utf8",
  })
    .filter(
      (path) =>
        path.endsWith(".ts") &&
        !path.endsWith(".test.ts") &&
        !path.split("/").includes("tests")
    )
    .map((path) => `agent/${path}`);

  // A file given by its address is fetched by the model's vendor itself, on every later call of the
  // session, from wherever the address points: past the gate, our sizing and the market's country,
  // and out of reach of a forget. So a file goes as its bytes, which the framework keeps in the
  // session's sandbox and the route model sizes, and never as `toolOutputPart.fileUrl` or a part
  // whose data is `{ type: "url" }`.
  it("goes as its bytes, never as an address the vendor fetches", () => {
    expect(agentSources).toEqual(
      expect.arrayContaining([
        "agent/subagents/browser-agent/tools/computer_action.ts",
      ])
    );
    const byAddress = agentSources.filter((file) =>
      /\bfileUrl\b|\btype:\s*"url"/u.test(readFileSync(file, "utf8"))
    );
    expect(byAddress).toEqual([]);
  });
});

/** The port a tool's row says it needs, as a plain name, so a port this tree does not know yet can be asked about. */
function portOf(name: string): string | undefined {
  return toolEntryOf(controlPlane, name)?.port;
}

/**
 * The coding workspace: the machine is reached only through
 * the gated `compute` port, from the one subagent that holds it. Model-written code runs there and
 * nowhere else (AD9), so the browser worker never gets a machine (BW3), and nothing the code agent
 * holds sends, pays or posts by itself: an effect comes back to a tool that asks (HX7, AD8).
 */
describe("the code agent's tools and the compute port", () => {
  const codeAgent = "agent/subagents/code-agent";
  const codeTools = `${codeAgent}/tools`;
  const declared = existsSync(`${codeAgent}/agent.ts`);
  /** The framework's shell and file tools, each mounted from a file of its own (AD3, HX13). */
  const hands = [
    "bash",
    "read_file",
    "write_file",
    "edit_file",
    "glob",
    "grep",
  ];
  const computeRows = () =>
    Object.keys(controlPlane.tools).filter(
      (name) => portOf(name) === "compute"
    );

  it.runIf(!declared)(
    "has no tool on the compute port while no code agent is declared",
    () => {
      expect(computeRows()).toEqual([]);
    }
  );

  it.skipIf(!declared)(
    "holds the framework's shell and file tools, each from a file of its own and on the compute port",
    () => {
      const held = offeredBy.get(codeTools) ?? new Map();
      expect(hands.filter((name) => !held.has(name))).toEqual([]);
      expect(
        hands.filter((name) => !existsSync(`${codeTools}/${name}.ts`))
      ).toEqual([]);
      expect(hands.filter((name) => portOf(name) !== "compute")).toEqual([]);
    }
  );

  it.skipIf(!declared)(
    "gates edit_file exactly as write_file, since either changes a file",
    () => {
      const write = toolEntryOf(controlPlane, "write_file");
      const edit = toolEntryOf(controlPlane, "edit_file");
      expect(edit?.effectClass).toBe(write?.effectClass);
      expect(edit?.port).toBe(write?.port);
      const held = offeredBy.get(codeTools);
      expect(held?.get("edit_file")?.approval === undefined).toBe(
        held?.get("write_file")?.approval === undefined
      );
    }
  );

  it.skipIf(!declared)(
    "holds nothing irreversible, so no send, payment or post leaves the machine's side by itself",
    () => {
      const irreversible = [...(offeredBy.get(codeTools)?.keys() ?? [])].filter(
        (name) =>
          toolEntryOf(controlPlane, name)?.effectClass === "irreversible"
      );
      expect(irreversible).toEqual([]);
    }
  );

  it.skipIf(!declared)(
    "is the only agent whose tools reach the compute port, beside the coordinator's one way in",
    () => {
      const held = new Set(offeredBy.get(codeTools)?.keys() ?? []);
      const elsewhere = computeRows().filter(
        (name) => !held.has(name) && name !== "run_code"
      );
      expect(elsewhere).toEqual([]);
      for (const [folder, tools] of offeredBy) {
        // Its own item readers share its one machine, so they are on its side (HX181).
        if (
          folder === codeTools ||
          folder.startsWith(`${codeAgent}/subagents/`)
        ) {
          continue;
        }
        expect(
          [...tools.keys()].filter((name) => portOf(name) === "compute")
        ).toEqual(
          folder === "agent/tools" && tools.has("run_code") ? ["run_code"] : []
        );
      }
    }
  );

  it.skipIf(!declared)(
    "reaches no browser from any file of the code agent's (BW3, HX10)",
    () => {
      const sources = readdirSync(codeAgent, {
        recursive: true,
        encoding: "utf8",
      })
        .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"))
        .map((path) => `${codeAgent}/${path}`);
      const reaching = sources.filter((file) =>
        /\bBrowserPort\b|\bownedBrowser\b|subagents\/browser-agent|computer_use|computer_action|@onkernel|playwright/u.test(
          readFileSync(file, "utf8")
        )
      );
      expect(reaching).toEqual([]);
    }
  );

  it("keeps the browser worker's own shell and file tools switched off, whatever the code agent holds", () => {
    const worker = "agent/subagents/browser-agent/tools";
    const switchedOff = ["bash", "read_file", "write_file", "edit_file"].filter(
      (name) =>
        /\bdisableTool\(\)/u.test(readFileSync(`${worker}/${name}.ts`, "utf8"))
    );
    expect(switchedOff).toEqual([
      "bash",
      "read_file",
      "write_file",
      "edit_file",
    ]);
  });
});

describe("a tool that reaches a vendor", () => {
  const workerTools = "agent/subagents/browser-agent/tools";

  it("on the browser goes through the port and nowhere else, in every file", () => {
    const direct = readdirSync(workerTools).filter((file) =>
      /\bkernel\.[a-z]|withBrowserClearance|@onkernel/u.test(
        readFileSync(`${workerTools}/${file}`, "utf8")
      )
    );
    expect(direct).toEqual([]);
  });

  it("on a connected account goes through one door, which asks the market on every call", () => {
    const client = readFileSync("agent/lib/google-workspace/client.ts", "utf8");
    expect(client).toContain("await requirePort(ctx, port");
    // Google's, and since wave 4 Outlook's, Slack's and Notion's, all through the same door.
    const door = /\bwith(?:GoogleAuth|ConnectedAccount)\(/u;
    const skipping = [
      "agent/lib/google-workspace/gmail.ts",
      "agent/lib/google-workspace/calendar.ts",
      "agent/lib/google-workspace/contacts.ts",
      "agent/tools/slack.ts",
      "agent/tools/notion.ts",
    ].filter((file) => !door.test(readFileSync(file, "utf8")));
    expect(skipping).toEqual([]);
  });

  it("through a port takes the turn's own control, which carries the trace and the account seam", () => {
    const skipping = ["web_search", "web_fetch"].filter((file) => {
      const source = readFileSync(`agent/tools/${file}.ts`, "utf8");
      return (
        !source.includes("turnStack(context)") ||
        !source.includes("ctl(context.abortSignal)")
      );
    });
    expect(skipping).toEqual([]);
  });

  it("has no other way out: core and the agent reach the network through compose", () => {
    expect(existsSync("tools/oxlint/architecture/rules")).toBe(true);
    const oxlint = readFileSync(".oxlintrc.jsonc", "utf8");
    expect(oxlint).toContain('"local-architecture/no-runtime-reach": "error"');
  });
});

/** A worker of one kind, holding every tool its kind may be granted. */
const worker = (kind: string, tools: readonly string[]): SessionAuth => ({
  current: {
    authenticator: "task-worker",
    principalId: "better-auth:user-1",
    principalType: "user",
    attributes: {
      taskId: "00000000-0000-4000-8000-000000000001",
      rootId: "00000000-0000-4000-8000-000000000001",
      attempt: "1",
      market: "us",
      channel: "telegram",
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
      grantedTools: tools.join(","),
      kind,
      workspaceId: accessScopeForUser("better-auth:user-1").workspaceId,
    },
  },
  initiator: null,
});

/** What a dangling line names, without the call and state it was found in. */
function namedIn(line: string) {
  return line.slice(line.indexOf(": ") + 2);
}

/**
 * What a model reads names only tools the same call holds (TOOL-TEXT-LINT, tool-use/I6): a call
 * to a name it does not hold is a hard failure where the name is withheld (`run_browser` on a
 * person's turn) and a wasted step where no tool has it. Every state a call can be in is read,
 * since the reads above take tools off it: a fresh chat with nothing connected, each connection,
 * everything set up, a group, a market without personal memory, a routine's run, its report and
 * each kind of worker. A word passes when it is a tool that call holds, a field or a value of a
 * schema, or, in a tool's own words, a field its own file writes into what it returns.
 */
describe("what a model reads: each tool's words, the prompts and the turn's notes", () => {
  /** What our client cannot ask Google for until the founders add `drive.file` and `tasks` (WA2). */
  const unaskableToday = [
    "files.read",
    "files.write",
    "tasks.read",
    "tasks.write",
    // HubSpot's marketing waits on HUBSPOT_OAUTH_ADDED_SCOPES (B2HSM2).
    "marketing.read",
    "marketing.draft",
  ];
  const fresh = (rows: readonly string[]): Reads => ({
    fresh: true,
    rows,
    unaskable: unaskableToday,
  });
  const everything: Reads = {
    fresh: false,
    rows: connectorProviders,
    unaskable: [],
  };
  const unset: Reads = { fresh: false, rows: undefined, unaskable: undefined };

  /** A routine's run, as `agent/lib/schedules/dispatch.ts` starts one. */
  const routineRun: SessionAuth = {
    current: {
      authenticator: "scheduled-worker",
      principalId: "better-auth:user-1",
      principalType: "user",
      attributes: {
        conversationChannel: "telegram",
        conversationId: "conversation-1",
        market: "us",
        scheduleId: "00000000-0000-4000-8000-000000000002",
        scheduledRunLeaseToken: "lease-1",
        scheduledRunId: "00000000-0000-4000-8000-000000000003",
        workspaceId: accessScopeForUser("better-auth:user-1").workspaceId,
      },
    },
    initiator: null,
  };
  /** What a routine found, as `agent/lib/schedules/report.ts` hands it to the conversation. */
  const routineReport: SessionAuth = {
    current: {
      authenticator: "scheduled-result",
      principalId: "better-auth:user-1",
      principalType: "user",
      attributes: {
        market: "us",
        workspaceId: accessScopeForUser("better-auth:user-1").workspaceId,
      },
    },
    initiator: null,
  };
  /**
   * Each call that is read, and the states it is read in. A person's turn is read whole: every
   * tool's words, every instruction, and the turn's notes where what they speak of is there. A routine's and a worker's role prompt
   * is read against what that call holds; a worker's serves every kind and says which kind uses
   * what, so a name in it is held by some kind of worker.
   */
  const calls: readonly {
    readonly call: string;
    readonly caller: SessionAuth;
    readonly states: readonly (readonly [string, Reads])[];
    readonly whole: boolean;
    readonly notes: boolean;
    readonly worker: boolean;
  }[] = [
    {
      call: "a person's turn",
      caller: turnAuth("tools"),
      states: [
        ["a fresh chat with nothing connected", fresh([])],
        ["Google connected", fresh(["google"])],
        ["Microsoft connected", fresh(["microsoft"])],
        ["Google and Microsoft", fresh(["google", "microsoft"])],
        ["a CRM and no mailbox", fresh(["hubspot"])],
        ["everything connected and carried", everything],
      ],
      whole: true,
      notes: true,
      worker: false,
    },
    ...(
      [
        ["a group's turn", turnAuth("tools", { inGroup: true })],
        [
          "a turn without personal memory",
          turnAuth("tools", { personalMemory: "off" }),
        ],
      ] as const
    ).map(([call, caller]) => ({
      call,
      caller,
      states: [
        ["a fresh chat", fresh([])],
        ["everything", everything],
      ] as const,
      whole: true,
      notes: false,
      worker: false,
    })),
    {
      call: "a routine's run",
      caller: routineRun,
      states: [
        ["a fresh chat", fresh([])],
        ["everything", everything],
      ],
      whole: false,
      notes: false,
      worker: false,
    },
    {
      call: "a routine's report",
      caller: routineReport,
      states: [["everything", everything]],
      whole: false,
      notes: false,
      worker: false,
    },
    ...Object.entries(workerKinds).map(([kind, { tools }]) => ({
      call: `a ${kind} worker`,
      caller: worker(kind, tools),
      states: [["everything", everything]] as const,
      whole: false,
      notes: false,
      worker: true,
    })),
  ];

  /**
   * Names owed by the owner of the file they are in. Only this list may be found, and each of it
   * must be: it shrinks as each is fixed. Empty since BG-3's merge, where the note "This may be
   * something to keep" (`core/turn/context.ts`) took the memory tools' names as the wire has them.
   */
  const owed: string[] = [];

  /**
   * The turn's notes that name tools: something to keep, a routine of theirs running, and what
   * they hold, as their document is recalled.
   */
  const notes = [
    ...buildTurnContext({
      now: Date.UTC(2026, 10, 13, 9),
      route: "tools",
      disclosedThisTurn: false,
      unansweredEarlier: false,
      saysSomethingToKeep: true,
    }),
    routinesNote([{ jobId: "schedule-1", label: "the fare to Sydney" }]),
    recallText(
      seedPrompts,
      memoryEntries(
        "<!-- eve-memory-file-v1 lastAllocatedIndex=1 -->\n0: they drink tea\n1: [rule] invoices go to my accountant first\n"
      )
    ).text,
  ];

  it("names no tool that call does not hold, in any state", async () => {
    const read: {
      readonly where: string;
      readonly whole: boolean;
      readonly notes: boolean;
      readonly worker: boolean;
      readonly held: Awaited<ReturnType<typeof heldBy>>;
      readonly instructions: readonly string[];
    }[] = [];
    // One state at a time: the reads it sets are the file's own, and each call reads them.
    for (const { call, caller, states, ...rides } of calls) {
      for (const [state, given] of states) {
        Object.assign(reads, given);
        try {
          read.push({
            where: `${call}, ${state}`,
            ...rides,
            // The notes ride where what they speak of is there: something carried, a routine
            // running, a document of theirs.
            notes: rides.notes && given === everything,
            // oxlint-disable-next-line eslint/no-await-in-loop -- Each state is set before its read.
            held: await heldBy(caller),
            // oxlint-disable-next-line eslint/no-await-in-loop -- The same state, the same call.
            instructions: await systemInstructionsFor(
              caller,
              (file) => rides.whole || file === "20-role.ts"
            ),
          });
        } finally {
          Object.assign(reads, unset);
        }
      }
    }
    // Every tool's name any call holds, and each memory tool by its bare name too, which only the
    // framework's prefix makes a tool: `save_memory` is `profile__save_memory` on the wire.
    const every = [
      ...offered.entries(),
      ...read.flatMap(({ held }) =>
        [...held].map(([name, { tool }]) => [name, tool] as const)
      ),
    ];
    const toolNames = new Set(
      every.flatMap(([name]) => [name, ...name.split("__").slice(1)])
    );
    const families = new Set(
      every.flatMap(([name]) =>
        name.includes("-") ? [name.split("-")[0] ?? ""] : []
      )
    );
    // What a schema anywhere names as a field or a value, and what our code writes as a field.
    const fieldWords = keysOurCodeWrites();
    for (const [, tool] of every) {
      schemaWordsIn(inputSchemaOf(tool), fieldWords);
    }
    const anyWorker = new Set([
      ...Object.values(workerKinds).flatMap(({ tools }) => tools),
      readParkedTool,
    ]);
    const dangling = read.flatMap((one) => {
      // A tool's name passes only where this call holds it; any other word that reads as one
      // passes only as a field.
      const names = (text: string) =>
        [...text.matchAll(namedLikeATool)]
          .map(([, word]) => word ?? "")
          .filter((word) =>
            toolNames.has(word)
              ? !one.held.has(word) && !(one.worker && anyWorker.has(word))
              : (word.includes("_") ||
                  families.has(word.split("-")[0] ?? "")) &&
                !fieldWords.has(word)
          );
      const ownWords = one.whole
        ? [...one.held].flatMap(([name, { tool }]) =>
            wordsOf(tool).flatMap((text) =>
              names(text).map((word) => `${one.where}: ${name} names ${word}`)
            )
          )
        : [];
      const prompts = one.instructions.flatMap((text) =>
        names(text).map((word) => `${one.where}: the instructions name ${word}`)
      );
      const turnNotes = one.notes
        ? notes.flatMap((text) =>
            names(text).map(
              (word) => `${one.where}: a turn's note names ${word}`
            )
          )
        : [];
      return ownWords.concat(prompts, turnNotes);
    });
    // Every call and state a name dangles in, then what is left once the owed ones are taken out.
    expect(
      [...new Set(dangling)].filter((line) => !owed.includes(namedIn(line)))
    ).toEqual([]);
    expect([...new Set(dangling.map(namedIn))].toSorted()).toEqual(
      owed.toSorted()
    );
  }, 240_000);
});

/**
 * A provider's tools ride only where they can run (TOOL-OFFER, tool-use/I3): Drive and Google
 * Tasks only once our client can ask Google for `drive.file` and `tasks` (3a), and a provider's
 * tools in a chat only for someone with an account row there (3b). The catalogue is resolved in
 * each state and counted as the framework counts it, to the token. The founders' wire is what is
 * on for a market standing at `internal`, under their overlay (FD1): LinkedIn's post is off there.
 */
describe("a provider's tools, by what can run", () => {
  const unaskableToday = [
    "files.read",
    "files.write",
    "tasks.read",
    "tasks.write",
    // HubSpot's marketing waits on HUBSPOT_OAUTH_ADDED_SCOPES (B2HSM2).
    "marketing.read",
    "marketing.draft",
  ];
  /** The founders' features: a market at `internal`, as the file and their overlay make it. */
  const founders = buildEffectiveControlPlane({
    file: {
      ...controlPlane,
      markets: Object.fromEntries(
        Object.entries(controlPlane.markets).map(([id, market]) => [
          id,
          id === "in" ? { ...market, status: "internal" } : market,
        ])
      ),
    },
    declarations: adapterRegistry.map((adapter) => adapter.handling),
    layers: [],
  }).plane.markets.in?.features;
  const onTheFoundersWire = (name: string) => {
    const feature = toolEntryOf(controlPlane, name)?.feature;
    return feature === undefined || founders?.[feature] === true;
  };

  /** What a person's own turn holds when their reads say this. */
  async function heldWith(given: typeof reads) {
    Object.assign(reads, given);
    try {
      return await heldBy(turnAuth("tools"));
    } finally {
      Object.assign(reads, {
        fresh: false,
        rows: undefined,
        unaskable: undefined,
      });
    }
  }

  /** Whose rows offer a provider file's tools in a chat; the rest of the catalogue rides for all. */
  const providersOf = {
    "agent/tools/calendar.ts": ["google"],
    "agent/tools/contacts.ts": ["google"],
    "agent/tools/drive.ts": ["google"],
    "agent/tools/gmail.ts": ["google"],
    "agent/tools/tasks_google.ts": ["google"],
    // And an Outlook the connection service holds, read through the relay (OLK2).
    "agent/tools/outlook.ts": ["microsoft", "app:outlook"],
    "agent/tools/slack.ts": ["slack"],
    // Microsoft Teams on the Microsoft sign-in (B2TEAMS1).
    "agent/tools/teams.ts": ["microsoft"],
    "agent/tools/notion.ts": ["notion"],
    "agent/tools/crm.ts": crmProviders,
    "agent/tools/marketing.ts": ["hubspot"],
    "agent/tools/linear.ts": ["linear"],
    "agent/tools/github.ts": ["github"],
    // Granola, then Fathom and Fireflies (field round 2, CDT2).
    "agent/tools/meeting_notes.ts": ["granola", "fathom", "fireflies"],
    "agent/tools/social.ts": ["linkedin"],
    "agent/tools/triage.ts": mailboxOffers,
  } satisfies Readonly<Record<string, readonly string[]>>;
  const askedFor = (
    name: string,
    file: string
  ): readonly string[] | undefined =>
    file === "agent/tools/investors.ts" &&
    toolEntryOf(controlPlane, name)?.port === "mail"
      ? mailboxOffers
      : Object.entries(providersOf).find(([path]) => path === file)?.[1];
  const behindScopes: ReadonlySet<string> = new Set([
    "agent/tools/drive.ts",
    "agent/tools/tasks_google.ts",
    "agent/tools/marketing.ts",
  ]);

  /** Each state, and what the framework counts of the tools it takes off: all, and the founders'. */
  const expected = [
    [
      "today's scopes, everything connected",
      connectorProviders,
      12,
      1648,
      12,
      1648,
    ],
    // Field round 2: meeting-notes names Fathom and Fireflies and takes a provider (32 tokens).
    // Round 3c (F07, CWK4 and CWK5): a new GitHub issue, a Linear change, a Notion database's
    // read and its new row, four tools and 392 tokens off a call that has none of the three.
    // The three GitHub tools' repository check moved into a refine the schema does not carry,
    // 39 tokens fewer on every state that has no GitHub (decision R3CX2).
    // Meeting notes ride only once the plane has been read, an unknown switch being off as for
    // every other tool a switch holds (A2V11), and this count reads none: one tool and 144 tokens
    // fewer on each state with no meeting-notes provider, all and the founders' alike.
    // The B2B round (B2L4): Teams' three tools (408 tokens) ride only with a Microsoft row, and
    // HubSpot's two marketing tools (315) only once its marketing scopes can be asked for.
    // The direct connections in depth (DL1): HubSpot's two marketing tools (369, DMKT8); crm-find's
    // lists and crm-read's timeline (365, DCRM), only with a CRM connected; slack-search and
    // teams-search, two tools more, and the Slack and Teams reads' threads, members and caps
    // (DCHAT). Every count here holds the depth, which rides wherever the rows name the provider.
    // OH7: the CRM tools' examples name no person, a token fewer where those tools come off; merged
    // with `v0.29.1` and re-measured once (B2BM5).
    // One reply (FJ2, FJ3): "Trash is a mail change" and "one tool for Gmail and Outlook
    // (mail-unsubscribe)", one tool more with nothing connected (8 tokens net), and the mail tools'
    // repeated words cut (41 fewer with Google, 32 with Microsoft); re-measured once (DLV3).
    // The clean-up, proved (OQ4, OQ5): "remove is trash" on the two update tools and the
    // unsubscribe's shorter words, one token fewer on the founders' wire where Gmail's tools ride
    // and come off; re-measured once (ML3).
    // Merged with `v0.32.0` (MG4): the inbox card and the quiet deals card are the turn's whole
    // answer, and a plain unread list is a mail search's, 18 tokens more where both come off and
    // one more where only the deals card does; re-measured once.
    // One message that still says what matters (MW1, MW2): the inbox card is led by the closing
    // words and never answers what is unread, even beside another ask, 10 tokens more where it
    // comes off (11 on the founders' wire); re-measured once.
    // The acceptance run's inbox (SXS3-7): the card's words from its seed, "what needs me" over
    // their unread mail theirs and `unread` its own, and "draft the rest" and "read further back"
    // said beside the card it made, where they apply: 27 tokens fewer where it comes off, on both
    // wires; re-measured once.
    ["today's scopes, nothing connected", [], 81, 14_036, 80, 13_867],
    ["today's scopes, Google", ["google"], 51, 8209, 50, 8040],
    ["today's scopes, Microsoft", ["microsoft"], 49, 8254, 48, 8084],
    [
      "today's scopes, Google and Microsoft",
      ["google", "microsoft"],
      36,
      5593,
      35,
      5424,
    ],
  ] as const;

  it("takes exactly a provider's tools off a call, counted to the token, the founders' wire beside", async () => {
    const count = await frameworkCount();
    const everything = await heldWith({
      fresh: false,
      rows: connectorProviders,
      unaskable: [],
    });
    const tokensOf = async (names: readonly string[]) =>
      (await count(
        Object.fromEntries(
          names.flatMap((name) => {
            const held = everything.get(name);
            return held ? [[name, held.tool] as const] : [];
          })
        )
      )) - (await count({}));
    const measured = [];
    for (const [state, rows] of expected) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each state is set before its read.
      const held = await heldWith({
        fresh: false,
        rows,
        unaskable: unaskableToday,
      });
      const gone = [...everything.keys()].filter((name) => !held.has(name));
      const connected: readonly string[] = rows;
      const owedOff = [...everything].flatMap(([name, { file }]) => {
        const providers = askedFor(name, file);
        const unconnected =
          providers !== undefined &&
          !providers.some((provider) => connected.includes(provider));
        return unconnected || behindScopes.has(file) ? [name] : [];
      });
      expect(gone.toSorted()).toEqual(owedOff.toSorted());
      const wire = gone.filter(onTheFoundersWire);
      measured.push([
        state,
        rows,
        gone.length,
        // oxlint-disable-next-line eslint/no-await-in-loop -- The same state's count.
        await tokensOf(gone),
        wire.length,
        // oxlint-disable-next-line eslint/no-await-in-loop -- The same state's count.
        await tokensOf(wire),
      ]);
    }
    expect(measured).toEqual(expected);
  }, 240_000);
});

/**
 * No person's name in what a turn's request carries before the conversation (OH7, OH8, OH15): every
 * tool every agent of ours can hold, a person who holds everything included, with every string its
 * schema carries as the model is shown it (each description, and each example, enum value, default
 * and key: the second cold check's `.meta({ examples: ["Priya"] })` went out unread when only
 * descriptions were read), and the root's system instructions on every route of every channel, as
 * they resolve. The words are read by `tests/helpers/model-words.ts`, which fails on any word, in
 * any case, that `tests/helpers/model-vocabulary.txt` does not hold where it stands. Every string of
 * production code and every text file under `agent` are read in `tests/source/model-words.test.ts`.
 */
/** A file of the installed framework's own build, by its path under `dist/src`. */
const frameworkFile = (path: string) =>
  join(
    dirname(createRequire(import.meta.url).resolve("eve/package.json")),
    "dist/src",
    path
  );

/** How the framework writes a tool's input schema for a model, zod's or a plain JSON Schema. */
type ToolInputSchema = z.infer<typeof toolDefinition>["inputSchema"];
const modelSchemaWriter = z.looseObject({
  serializeModelInputSchema: z.custom<
    (schema: ToolInputSchema) => JsonSchema | null | undefined
  >((value) => value instanceof Function),
  defineJsonSchema: z.custom<(schema: JsonSchema) => ToolInputSchema>(
    (value) => value instanceof Function
  ),
});

/** What the framework's catalog routes are built from: its deferred tools and skills. */
interface CatalogCallable {
  readonly deferred: ReadonlyMap<
    string,
    {
      readonly name: string;
      readonly description: string;
      readonly deferred: true;
    }
  >;
  readonly skills: ReadonlyMap<
    string,
    {
      readonly name: string;
      readonly description: string;
      readonly deferred: true;
    }
  >;
  readonly connections: readonly never[];
  readonly describe: (entry: { readonly description: string }) => string;
  readonly get: () => undefined;
}

/** The framework's own routes to deferred tools and skills (`eve__search`, `eve__tool`, `eve__skill`). */
const catalogRoutes = z.looseObject({
  catalogTools: z.custom<
    (
      callable: CatalogCallable,
      reach: {
        readonly connections: boolean;
        readonly searchableSkills: boolean;
        readonly skills: boolean;
        readonly tools: boolean;
      },
      announcements: {
        readonly catalog: Readonly<Record<string, never>>;
        readonly skills: Readonly<Record<string, never>>;
      }
    ) => ReadonlyMap<
      string,
      { readonly definition: z.infer<typeof toolDefinition> }
    >
  >((value) => value instanceof Function),
});

/** The "Available skills" section the framework puts at the head of a request's system words. */
const skillsSection = z.looseObject({
  formatAvailableSkillsSection: z.custom<
    (
      skills: readonly {
        readonly name: string;
        readonly description: string;
        readonly hasFiles: boolean;
      }[]
    ) => string | null
  >((value) => value instanceof Function),
});

/** A root skill module's definition: what the section lists it by, and whether it waits to be found. */
const skillDefinition = z.looseObject({
  description: z.string(),
  deferred: z.boolean().optional(),
});

/**
 * The root's skills the section announces: every skill not deferred, as its module defines it.
 * Since registry batch 3 each design skill is a module whose words are its seeds' (PRG110); the
 * brand kit's is per person, and a static module's definition is what eve lists.
 */
async function announcedSkills() {
  const files = readdirSync("agent/skills")
    .filter((file) => file.endsWith(".ts"))
    .toSorted();
  const definitions = await Promise.all(
    files.map(async (file) => {
      const { default: definition } = loadedFile.parse(
        await import(
          /* @vite-ignore */ join(process.cwd(), "agent/skills", file)
        )
      );
      return { file, read: skillDefinition.safeParse(definition) };
    })
  );
  return definitions.flatMap(({ file, read }) =>
    !read.success || read.data.deferred === true
      ? []
      : [
          {
            name: file.replace(/\.ts$/u, ""),
            description: read.data.description,
            hasFiles: true,
          },
        ]
  );
}

describe("the words a turn's request carries before the conversation", () => {
  const channels = ["telegram", "imessage", "whatsapp"] as const;

  /**
   * Every string a tool puts on the wire: its description, and all its schema says, as the
   * framework writes the schema for a model (a plain JSON Schema such as `ask_question`'s too).
   */
  async function stringsOfTool() {
    const { serializeModelInputSchema } = modelSchemaWriter.parse(
      await import(/* @vite-ignore */ frameworkFile("tools/schema.js"))
    );
    return (tool: z.infer<typeof toolDefinition>) => [
      tool.description,
      ...stringsOfJson(
        JSON.stringify(
          tool.inputSchema === undefined
            ? null
            : (serializeModelInputSchema(tool.inputSchema) ?? null)
        )
      ),
    ];
  }

  /**
   * The framework's own tools a call carries where a tool or a skill is deferred (FD1 at
   * internal), with and without a connection, as it words each.
   */
  async function frameworkRoutes() {
    const { catalogTools } = catalogRoutes.parse(
      await import(
        /* @vite-ignore */ frameworkFile("execution/catalog/catalog-tools.js")
      )
    );
    const entry = {
      name: "a_tool",
      description: "A tool.",
      deferred: true,
    } as const;
    const skill = {
      name: "a_skill",
      description: "A skill.",
      deferred: true,
    } as const;
    const callable: CatalogCallable = {
      deferred: new Map([[entry.name, entry]]),
      skills: new Map([[skill.name, skill]]),
      connections: [],
      describe: ({ description }: { readonly description: string }) =>
        description,
      get: () => undefined,
    };
    return [false, true].flatMap((connections) =>
      Array.from(
        catalogTools(
          callable,
          { connections, searchableSkills: true, skills: true, tools: true },
          { catalog: {}, skills: {} }
        )
      )
    );
  }

  async function onTheWire() {
    const everyStringOf = await stringsOfTool();
    const tools = [
      ...offered,
      ...(await frameworkRoutes()).map(
        ([name, { definition }]) => [name, definition] as const
      ),
    ].flatMap(([name, tool]) =>
      everyStringOf(tool).map((text) => [`tool:${name}`, text] as const)
    );
    const { formatAvailableSkillsSection } = skillsSection.parse(
      await import(
        /* @vite-ignore */ frameworkFile("execution/skills/instructions.js")
      )
    );
    const skillWords = formatAvailableSkillsSection(await announcedSkills());
    const callers = channels.flatMap((channel) =>
      personTurns.map(
        ([turn, caller]) =>
          [
            `${turn.replaceAll(" ", "-")}:${channel}`,
            {
              ...caller,
              current: {
                ...caller.current,
                attributes: {
                  ...caller.current.attributes,
                  conversationChannel: channel,
                },
              },
            },
          ] as const
      )
    );
    const instructions = (
      await Promise.all(
        callers.map(async ([turn, caller]) =>
          // The skills section heads the system words, before the root's own (eve 1.0.0-rc.8).
          [
            ...(skillWords === null ? [] : [skillWords]),
            ...(await systemInstructionsFor(caller)),
          ].map((text) => [`instructions:${turn}`, text] as const)
        )
      )
    ).flat();
    return [...tools, ...instructions];
  }

  it("reads every tool and the instructions of every route and channel", async () => {
    const wire = await onTheWire();
    // So an empty list below means something.
    expect(offered.size).toBeGreaterThan(250);
    // The framework's own words too: its routes to deferred tools and its skills section.
    const places = new Set(wire.map(([where]) => where));
    for (const route of [
      "tool:eve__search",
      "tool:eve__tool",
      "tool:eve__skill",
    ]) {
      expect(places).toContain(route);
    }
    expect(
      wire.some(
        ([where, text]) =>
          where.startsWith("instructions:") &&
          text.startsWith("Available skills")
      )
    ).toBe(true);
    expect(
      wire.filter(([where]) => where.startsWith("instructions:")).length
    ).toBeGreaterThan(channels.length * personTurns.length);
  }, 240_000);

  it("reads every string of a schema, an example and an enum value included", async () => {
    const everyStringOf = await stringsOfTool();
    const tool = {
      description: "Send it to the person they name.",
      inputSchema: z.object({
        to: z.string().meta({ examples: ["Priya"] }),
        how: z.enum(["text", "oluwaseun"]).default("text"),
      }),
    };
    expect(
      unaccountedWords(
        everyStringOf(tool).map((text) => ["tool:a_tool", text] as const)
      ).map(({ word }) => word)
    ).toEqual(expect.arrayContaining(["priya", "oluwaseun"]));
  });

  it("reads a plain JSON Schema's nested words as well, as the framework's own `ask_question` has one", async () => {
    const everyStringOf = await stringsOfTool();
    const { defineJsonSchema } = modelSchemaWriter.parse(
      await import(/* @vite-ignore */ frameworkFile("tools/schema.js"))
    );
    const tool = {
      description: "Ask them.",
      inputSchema: defineJsonSchema({
        type: "object",
        properties: {
          options: {
            type: "array",
            items: {
              type: "object",
              properties: {
                label: { type: "string", description: "Oluwaseun's choice." },
              },
            },
          },
        },
      }),
    };
    expect(
      unaccountedWords(
        everyStringOf(tool).map((text) => ["tool:a_tool", text] as const)
      ).map(({ word }) => word)
    ).toContain("oluwaseun");
  });

  it("has no word it cannot account for, a person's name above all", async () => {
    const wire = await onTheWire();
    expect(
      unaccountedWords(wire).map(
        ({ where, word, kind }) => `${where}: ${word} (${kind})`
      )
    ).toEqual([]);
    // A line of the list for a place on the wire that no longer says it goes too.
    expect(unusedLines(wire, (place) => place.includes(":"))).toEqual([]);
  }, 240_000);
});
