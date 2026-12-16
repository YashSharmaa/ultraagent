/**
 * A long bank export's answer and its spreadsheet are one message where one reply holds (MZ5;
 * decision SXS2-P3-6). Step P3 built the statement's caption from what they asked first, and where
 * those lines could not fit a caption it made none: `make_document` then sent the answer as a
 * message of its own and the file after it, two messages, which a 34-month business export with a
 * duplicate that recurs reached. The real tool and the real local documents adapter on a person's
 * turn, real SQL for what is kept, a fake channel that counts what it is asked to send, and the
 * answer's own message path recorded. Made-up account.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type * as EveTools from "eve/tools";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";
import type { ChannelPort } from "@core/ports/channel";
import { documentFrameClose, documentFrameOpen } from "@core/media/notes";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import type * as Delivery from "@agent/lib/messaging/delivery";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
import {
  longStatementCsv,
  longStatementRules,
  monthsFrom,
  recurringDuplicateCsv,
} from "@tests/helpers/long-statement";
import { toolContextFor } from "@tests/helpers/tool-context";

const client = new PGlite();
const database = drizzle(client);

interface World {
  database?: typeof database;
  /** Each file the channel was asked to send, with its caption. */
  files: { readonly name: string; readonly caption: string }[];
  /** Each message of words the channel was asked to send. */
  said: string[];
  /** The keys of every message sent outside the file's own path. */
  owed: string[];
  blobs: Map<string, Uint8Array>;
}
const world = vi.hoisted((): World => ({
  files: [],
  said: [],
  owed: [],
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
// The answer's own message, ahead of the file, is the second message this guards against.
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<typeof Delivery>()),
  sendOwed: (input: { readonly key: string; readonly body: string }) => {
    world.owed.push(input.key);
    world.said.push(input.body);
    return Promise.resolve("landed");
  },
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: {
        latest: { plane },
        effective: () => Promise.resolve({ plane }),
      },
    },
  };
});
// The real registry on its deployed seeds, as a server with no rows reads it (decision PRG80).
vi.mock("@agent/lib/registry/turn", async () => {
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    turnPrompts: (turn: {
      readonly turnKey?: string | undefined;
      readonly market: string;
      readonly population?: string | undefined;
    }) =>
      seedRegistry.forTurn(turn.turnKey, {
        market: turn.market,
        population: turn.population,
      }),
  };
});
vi.mock("@agent/lib/documents/stores", () => ({
  destinationOf: () => Promise.resolve({ to: "phone" }),
  claimOffer: () => Promise.resolve(false),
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
      sendFile: (...[, file, options]: Parameters<ChannelPort["sendFile"]>) => {
        world.files.push({ name: file.name, caption: options.caption ?? "" });
        return Promise.resolve({ mode: "native" });
      },
      say: (
        ...[, bubbles]: Parameters<ChannelPort["say"]>
      ): ReturnType<ChannelPort["say"]> => {
        world.said.push(bubbles.map(({ text }) => text).join("\n"));
        return Promise.resolve(bubbles.map(() => ({ mode: "native" })));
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

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  world.database = database;
});
afterAll(async () => {
  await client.close();
});

let people = 0;

/** `make_document` on a person's own turn, from their export, as the model would call it. */
async function statementOf(csv: string, title: string) {
  world.files = [];
  world.said = [];
  world.owed = [];
  people += 1;
  const externalId = `long-statement-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
  const auth = {
    current: messagingAuth({
      userId: identity.userId,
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
  const messages = [
    {
      role: "user",
      content: `They attached a file called "business-account.csv".\n${documentFrameOpen}\n${csv}\n${documentFrameClose}\nfind the duplicates and tell me what we spend on subscriptions each month`,
    },
  ];
  const result = await tool.execute(
    z.instanceof(z.ZodType).parse(tool.inputSchema).parse({
      format: "xlsx",
      title,
      from_their_file: longStatementRules,
    }),
    // SAFETY: the tool reads the session's auth and the messages the model was given.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields the tool reads.
    {
      ...toolContextFor({ auth, callId: "call-statement", channel }),
      messages,
    } as never
  );
  return z
    .looseObject({
      made: z.boolean(),
      sent: z.boolean().optional(),
      note: z.string(),
    })
    .parse(result);
}

describe("a long export's answer and its file are one message (SXS2-P3-6)", () => {
  it("22 months, three price changes and a duplicate that recurs: the answer is the file's caption, never a message ahead of it", async () => {
    const span = monthsFrom("2025-01", 22);
    const result = await statementOf(
      longStatementCsv({
        months: span,
        priced: [
          { payee: "Code Host", before: "2025-06", price: 40 },
          { payee: "Docs Suite", before: "2025-09", price: 64 },
          { payee: "Team Chat", before: "2026-02", price: 80 },
        ],
        // Sketchpad charged twice on the same day in every fifth month.
        planted: span
          .filter((_, at) => at % 5 === 2 && at < span.length - 2)
          .map((month) => [`${month}-03`, "Sketchpad", -45] as const),
      }),
      "Business account, Jan 2025 to Oct 2026"
    );
    expect(result).toMatchObject({ made: true, sent: true });
    // One message: the file, its caption the answer. Before, its caption was none, and the answer
    // went as a message of its own ahead of the file.
    expect(world.owed).toEqual([]);
    expect(world.said).toEqual([]);
    expect(world.files).toHaveLength(1);
    const [file] = world.files;
    expect(file?.caption).toMatch(
      /^Two to look at first, both large:\n1\. "Harbr Design Studio" took \$9,800 on 2 Oct 2026/u
    );
    expect(file?.caption).toContain(
      "Subscriptions by month: Jan to Feb 2025 $340.99 each, Mar 2025 $385.99,"
    );
    expect(file?.caption.length ?? 0).toBeLessThanOrEqual(1000);
  });

  it("34 months, more than one sheet's columns hold: no file, and the answer goes alone, saying so, as the one message", async () => {
    const result = await statementOf(
      recurringDuplicateCsv(),
      "Business account, Jan 2024 to Oct 2026"
    );
    expect(result.made).toBe(false);
    expect(world.files).toEqual([]);
    // One message, keyed as the turn's answer, whose last line says no file was made.
    expect(world.owed).toHaveLength(1);
    expect(world.owed[0]).toMatch(/:reply:statement$/u);
    expect(world.said).toHaveLength(1);
    expect(world.said[0]).toMatch(/^Two to look at first/u);
    expect(world.said[0]?.split("\n\n").at(-1)).toBe(
      "I couldn't make the spreadsheet: your export is longer than one sheet I make can hold."
    );
    // The model is told it went and not to try the file again: before, it was told to fix a
    // sheet's 38 columns it never wrote, and the answer went with nothing after it.
    expect(result.note).toContain(
      "Do not call make_document again for this export."
    );
    expect(result.note).not.toMatch(/Fix it and try again/u);
  });
});
