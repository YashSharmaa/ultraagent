/**
 * A question answered with a file is answered in the chat too (decision SXS1-3). On the acceptance
 * run of 2026-11-26 (scenario 14) two questions about a spreadsheet, which region grew fastest and
 * which one to worry about, got a PowerPoint captioned with its title and nothing else: after the
 * file went, `make_document` told the model it was "the whole message" and to "add nothing unless
 * you ask them something". Now the note after a sent file asks for the answer in the chat, first,
 * with why and the figures that decide it, whether the file went to the phone or to their store.
 * The real tool and the real local documents adapter on a person's turn, real SQL for what is kept,
 * and a fake channel and store; made-up people and figures.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type * as EveTools from "eve/tools";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";
import type { ChannelPort } from "@core/ports/channel";
import type { DocumentSpecInput } from "@core/ports/document";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";

const client = new PGlite();
const database = drizzle(client);

interface World {
  database?: typeof database;
  /** Where their files go: the chat, or their store. */
  to: "phone" | "store";
  sent: string[];
  stored: string[];
  /** Each line said in the chat, as the store's link goes. */
  said: string[];
  blobs: Map<string, Uint8Array>;
}
const world = vi.hoisted((): World => ({
  to: "phone",
  sent: [],
  stored: [],
  said: [],
  blobs: new Map(),
}));

vi.mock("eve/tools", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveTools>())
);
vi.mock("@db", () => ({
  get db() {
    return world.database;
  },
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  traceMetric: () => undefined,
  auditLater: () => undefined,
  logFailure: () => undefined,
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  // The registry's seeds, for the notes a marked file's result reads (MFF13).
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    productionComposition: {
      get prompts() {
        return seedRegistry;
      },
      source: {
        latest: { plane },
        effective: () => Promise.resolve({ plane }),
      },
    },
  };
});
vi.mock("@agent/lib/documents/stores", () => ({
  destinationOf: () =>
    Promise.resolve(
      world.to === "store"
        ? {
            to: "store",
            provider: "google",
            folder: { kind: "app", name: "test" },
          }
        : { to: "phone" }
    ),
  claimOffer: () => Promise.resolve(false),
  storeMadeFile: (input: { readonly title: string }) => {
    world.stored.push(input.title);
    return Promise.resolve({ url: "https://drive.example.test/file/1" });
  },
}));
vi.mock("@agent/lib/turn-stack", () => {
  const stack = {
    document: createLocalDocumentsPort(),
    blob: {
      put: (key: string, bytes: Uint8Array) => {
        world.blobs.set(key, bytes);
        return Promise.resolve();
      },
      get: (key: string) => Promise.resolve(world.blobs.get(key)),
      delete: (key: string) => {
        world.blobs.delete(key);
        return Promise.resolve();
      },
    },
    channel: {
      capabilities: () => Promise.reject(new Error("not read here")),
      sendFile: (...[, file]: Parameters<ChannelPort["sendFile"]>) => {
        world.sent.push(file.name);
        return Promise.resolve({ mode: "native" });
      },
      say: (...[, parts]: Parameters<ChannelPort["say"]>) => {
        world.said.push(...parts.map((part) => part.text));
        return Promise.resolve([{ mode: "native" }]);
      },
    },
  };
  return {
    turnStack: () =>
      Promise.resolve({
        stack,
        ctl: (signal?: AbortSignal) => ({
          market: "dev",
          signal: signal ?? new AbortController().signal,
        }),
      }),
  };
});

const { default: documentTools } = await import("@agent/tools/documents");

let conversationId = "";
let people = 0;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  world.database = database;
});
afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  world.to = "phone";
  world.sent = [];
  world.stored = [];
  world.said = [];
  people += 1;
  const externalId = `made-answer-${String(people)}`;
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

async function makeDocument(input: DocumentSpecInput) {
  const auth = {
    current: messagingAuth({
      userId: "u",
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey: `turn-${conversationId}`,
      inboundId: 1n,
      subjectHash: "abcdefabcdefabcd",
    }),
    initiator: null,
  };
  const channel = { kind: "channel:simulator" as const, metadata: {} };
  const tool = dynamicTool(
    await evaluateDynamic(documentTools, dynamicContextFor({ auth, channel })),
    "make_document"
  );
  const result = await tool.execute(
    z.instanceof(z.ZodType).parse(tool.inputSchema).parse(input),
    toolContextFor({ auth, callId: "call-file", channel })
  );
  return z.looseObject({ made: z.boolean(), note: z.string() }).parse(result);
}

/** A one-page answer about made-up regional sales, as a file asked for beside two questions. */
const salesFile: DocumentSpecInput = {
  format: "pdf",
  title: "Revenue by region, first half",
  blocks: [
    { type: "heading", text: "Revenue by region", level: 1 },
    {
      type: "paragraph",
      text: "Coastal grew fastest from the first quarter to the second, up 38%. Inland barely moved, up 3%, and fell in the last month.",
    },
  ],
};

/**
 * The PDF's two figures are in nothing this made-up chat holds, and a PDF's prose is traced since
 * MFF5: the first call tells the model so, once, and sends nothing (MFF3); the file goes on the next.
 */
async function toldOnceThenMade(input: DocumentSpecInput) {
  const told = await makeDocument(input);
  expect(told.made).toBe(false);
  expect(told.note).toMatch(
    /38%, 3% is in nothing they said or you read here/u
  );
  expect(world.sent).toHaveLength(0);
  expect(world.stored).toHaveLength(0);
  return await makeDocument(input);
}

describe("a question answered with a file is answered in the chat too (SXS1-3)", () => {
  it("asks for the answer in the chat after a file sent to the chat, never 'the whole message'", async () => {
    const result = await toldOnceThenMade(salesFile);
    expect(result.made).toBe(true);
    expect(world.sent).toHaveLength(1);
    expect(result.note).toMatch(/answer it now in the chat/u);
    expect(result.note).toMatch(/the answer first, then why/u);
    expect(result.note).not.toMatch(/whole message/u);
  });

  it("asks the same after a file kept in their store, whose link went to them", async () => {
    world.to = "store";
    const result = await toldOnceThenMade(salesFile);
    expect(result.made).toBe(true);
    expect(world.stored).toHaveLength(1);
    expect(result.note).toMatch(/answer it now in the chat/u);
    expect(result.note).not.toMatch(/whole message/u);
    // The link goes before the marker, which ends the line once (MFF13; before, the link ended it).
    const [line = ""] = world.said;
    expect(line.split("\n").at(-1)).toBe(
      controlPlane.copy.tasks.notDoubleCheckedAll
    );
    expect(line).toContain("https://drive.example.test/file/1\n\n");
    // The marked note, from the registry (note/made-file.marked), word for word as the code string
    // wrote it before the move.
    expect(result.note).toBe(
      "It is in their own store, in our app's folder or the one they chose, read back from there, and its link has gone to them. Do not send the link again or paste the file. If their message asked a question or for a judgement, such as which is largest, what changed most or whether it is worth it, answer it now in the chat from what you worked out: the answer first, then why, with the figures that decide it, so they never have to open the file to read it. Otherwise say in a line at most what is in it, from holds. Its caption ends with a line that some figures were not double-checked; do not repeat or contradict it."
    );
  });
});
