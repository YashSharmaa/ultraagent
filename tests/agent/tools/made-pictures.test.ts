/**
 * A made picture goes in the chat (W18, ruling R5; acceptance test S28). With their Drive connected,
 * `make_image` sent the picture there and only its link reached the chat; "show me the pic here"
 * drew a new one, since nothing could send a made picture again; and "same picture but at night"
 * drew a third from words, since `edit_image` took only a photo they sent. Here: the picture goes
 * in the chat, `send_picture` sends one already made again (or to their store when they ask), and
 * `edit_image` edits a picture made in this chat, only theirs. Real SQL for the made files, a fake
 * picture service, channel and store; made-up people only.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type * as EveTools from "eve/tools";
import { z } from "zod";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import controlPlane from "@config/control-plane";
import { madeFiles } from "@db/schema/files";
import { madePicturesOf } from "@db/services/files";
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
import type { ChannelPort } from "@core/ports/channel";

const client = new PGlite();
const database = drizzle(client);

/** A real one-pixel PNG, as a picture service hands one back. */
const pixel = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
  ),
  (char) => char.charCodeAt(0)
);
/** Another, so an edit's bytes differ from what was made. */
const edited = Uint8Array.from([...pixel.slice(0, -1), 0x83]);

interface Sent {
  readonly name: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

interface World {
  database?: typeof database;
  drawn: string[];
  edits: { prompt: string; bytes: Uint8Array }[];
  sent: Sent[];
  said: string[];
  stored: string[];
  blobs: Map<string, Uint8Array>;
}
const world = vi.hoisted((): World => ({
  drawn: [],
  edits: [],
  sent: [],
  said: [],
  stored: [],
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
  return {
    productionComposition: {
      source: {
        latest: { plane },
        effective: () => Promise.resolve({ plane }),
      },
    },
  };
});
// Their Drive is connected, as the founders' was in S28.
vi.mock("@agent/lib/documents/stores", () => ({
  destinationOf: () =>
    Promise.resolve({
      to: "store",
      provider: "google",
      folder: { kind: "app", name: "test" },
    }),
  claimOffer: () => Promise.resolve(false),
  storeMadeFile: (input: { readonly title: string }) => {
    world.stored.push(input.title);
    return Promise.resolve({ url: "https://drive.example.test/file/1" });
  },
}));
vi.mock("@agent/lib/turn-stack", () => {
  const stack = {
    image: {
      generate: (request: { readonly prompt: string }) => {
        world.drawn.push(request.prompt);
        return Promise.resolve({ bytes: pixel });
      },
      edit: (request: {
        readonly prompt: string;
        readonly image: { readonly bytes: Uint8Array };
      }) => {
        world.edits.push({
          prompt: request.prompt,
          bytes: request.image.bytes,
        });
        return Promise.resolve({ bytes: edited });
      },
    },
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
        world.sent.push(file);
        return Promise.resolve({ mode: "native" });
      },
      say: (...[, parts]: Parameters<ChannelPort["say"]>) => {
        world.said.push(...parts.map(({ text }) => text));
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
const { default: imageTools } = await import("@agent/tools/edit_image");

let conversationId = "";
let userId = "";
let people = 0;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  world.database = database;
});
afterAll(async () => {
  await client.close();
});

async function aPerson() {
  people += 1;
  const externalId = `pictures-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversation = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
  return { conversation, user: identity.userId };
}

beforeEach(async () => {
  world.drawn = [];
  world.edits = [];
  world.sent = [];
  world.said = [];
  world.stored = [];
  ({ conversation: conversationId, user: userId } = await aPerson());
});

function authFor(conversation: string) {
  return {
    current: messagingAuth({
      userId: "u",
      channel: "simulator",
      conversationId: conversation,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey: `turn-${conversation}`,
      inboundId: 1n,
      subjectHash: "abcdefabcdefabcd",
    }),
    initiator: null,
  };
}

async function toolOf(
  tools: typeof documentTools,
  name: string,
  conversation = conversationId
) {
  const auth = authFor(conversation);
  const resolved = await evaluateDynamic(
    tools,
    dynamicContextFor({
      auth,
      channel: { kind: "channel:simulator", metadata: {} },
    })
  );
  const tool = dynamicTool(resolved, name);
  return (
    input: Readonly<Record<string, string | boolean | undefined>>,
    callId = `call-${String(Math.random())}`
  ) =>
    tool.execute(
      z.instanceof(z.ZodType).parse(tool.inputSchema).parse(input),
      toolContextFor({
        auth,
        callId,
        channel: { kind: "channel:simulator", metadata: {} },
      })
    );
}

/** The scenario's own made-up words. */
const cat = "A cartoon of a ginger cat drinking chai at a roadside tea stall";

describe("a made picture goes in the chat (W18, R5, S28)", () => {
  it("sends the picture itself, not a link to their store, with Drive connected", async () => {
    const make = await toolOf(documentTools, "make_image");
    const result = await make({ prompt: cat });
    expect(result).toMatchObject({ made: true, sent: true });
    expect(world.sent).toHaveLength(1);
    expect(world.sent[0]?.mediaType).toBe("image/png");
    expect(world.stored).toEqual([]);
  });

  it('sends the same picture again for "show it here", with no new drawing', async () => {
    const make = await toolOf(documentTools, "make_image");
    await make({ prompt: cat });
    const send = await toolOf(imageTools, "send_picture");
    expect(await send({ picture: "last" })).toMatchObject({ sent: true });
    expect(world.drawn).toHaveLength(1);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[1]?.bytes).toEqual(world.sent[0]?.bytes);
  });

  it("puts a copy in their store only when they ask", async () => {
    const make = await toolOf(documentTools, "make_image");
    await make({ prompt: cat });
    const send = await toolOf(imageTools, "send_picture");
    expect(await send({ picture: "last", to_drive: true })).toMatchObject({
      sent: true,
    });
    expect(world.stored).toHaveLength(1);
  });

  it('edits the picture it made for "same picture but at night", rather than drawing a new one', async () => {
    const make = await toolOf(documentTools, "make_image");
    await make({ prompt: cat });
    const edit = await toolOf(imageTools, "edit_image");
    const result = await edit({
      picture: "last",
      change: "at night with fairy lights, and give the cat round glasses",
      shows_a_person: false,
    });
    expect(result).toMatchObject({ edited: true, sent: true });
    expect(world.drawn).toHaveLength(1);
    expect(world.edits).toHaveLength(1);
    expect(world.edits[0]?.bytes).toEqual(pixel);
    expect(world.sent.at(-1)?.bytes).toEqual(edited);
    expect(world.stored).toEqual([]);
  });

  it("takes the latest picture it made, never a page's card made after it", async () => {
    const make = await toolOf(documentTools, "make_image");
    await make({ prompt: cat });
    await database.insert(madeFiles).values({
      conversationId,
      userId,
      market: "dev",
      kind: "image",
      format: "png",
      title: "A page",
      name: "page-card.png",
      mediaType: "image/png",
      bytes: edited.byteLength,
      blobKey: "made/elsewhere/card",
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    world.blobs.set("made/elsewhere/card", edited);
    const send = await toolOf(imageTools, "send_picture");
    await send({ picture: "last" });
    expect(world.sent.at(-1)?.bytes).toEqual(pixel);
  });

  it("never takes a picture from another conversation, by id or as the last", async () => {
    const make = await toolOf(documentTools, "make_image");
    await make({ prompt: cat });
    const [mine] = await database.select().from(madeFiles);
    const other = await aPerson();
    const edit = await toolOf(imageTools, "edit_image", other.conversation);
    expect(
      await edit({
        picture: mine?.id,
        change: "at night",
        shows_a_person: false,
      })
    ).toMatchObject({ edited: false });
    const send = await toolOf(imageTools, "send_picture", other.conversation);
    expect(await send({ picture: "last" })).toMatchObject({ sent: false });
    expect(world.edits).toEqual([]);
    expect(world.sent).toHaveLength(1);
    expect(controlPlane.tools.send_picture).toBeDefined();
  });
});

// Cold verifier v1: each of the lookup's four conditions could come out alone with this file still
// green. Each row below differs from theirs by one condition, so taking any one out lets that row
// in (decision SX17).
describe("the picture lookup finds only theirs, from this chat, kept and not forgotten", () => {
  it("leaves out each row that differs by one condition", async () => {
    const otherChat = await aPerson();
    const someoneElse = await aPerson();
    const now = new Date();
    const kept = new Date(now.getTime() + 86_400_000);
    const row = (
      name: string,
      change: Partial<typeof madeFiles.$inferInsert> = {}
    ): typeof madeFiles.$inferInsert => ({
      conversationId,
      userId,
      market: "dev",
      kind: "image",
      format: "png",
      title: name,
      name: "picture.png",
      mediaType: "image/png",
      bytes: pixel.byteLength,
      blobKey: `made/${name}`,
      expiresAt: kept,
      ...change,
    });
    await database.insert(madeFiles).values([
      row("theirs"),
      // The same person's other chat.
      row("other-chat", { conversationId: otherChat.conversation }),
      // Someone else's picture in this chat, as in a group.
      row("someone-elses", { userId: someoneElse.user }),
      // One they asked to forget.
      row("forgotten", { forgottenAt: now }),
      // One someone else sent them.
      row("received", { receivedFromUserId: someoneElse.user }),
      // Past its keeping.
      row("expired", { expiresAt: new Date(now.getTime() - 1000) }),
      // A page's card, not a picture drawn for them.
      row("card", { name: "page-card.png" }),
    ]);
    const found = await madePicturesOf(database, {
      conversationId,
      userId,
      names: ["picture.png", "edited.png"],
      now,
    });
    expect(found.map(({ title }) => title)).toEqual(["theirs"]);
  });
});
