/**
 * A reaction GIF with no GIF library (the founder's direction of 2026-11-16; decisions PXG1 to
 * PXG6), through the real `send_reaction_gif` tool: where the library's port has nothing this market
 * may use, the GIF is made in the code machine and sent as an animation by the real Telegram adapter
 * to a fake Bot API, and no GIF vendor is asked. A tester without the made path's switch is never
 * offered the tool. The machine is a fake that hands back a GIF built here by hand; the real script
 * runs under gVisor in the image's self-check and in `scripts/lib/scenarios/people/gifs.ts`.
 */
import type * as EveTools from "eve/tools";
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
import { createTelegramPort } from "@adapters/channel/telegram/port";
import controlPlane from "@config/control-plane";
import type * as Settings from "@config/settings";
import type * as FilesService from "@db/services/files";
import type * as Trace from "@agent/lib/messaging/trace";
import type * as TurnRouting from "@agent/lib/turn-routing";
import { aiImageLine } from "@core/brand/mark";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { ControlPlane } from "@core/control-plane/types";
import { madeGifPaths, reactionGifCommand } from "@core/media/made-gif";
import type { BlobPort } from "@core/ports/blob";
import { EmptyChainError } from "@core/ports/common";
import { readGif } from "@core/ports/out-media";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import type { EqMode } from "@core/turn/eq/modes";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
import { startFakeTelegram } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { toolContextFor } from "@tests/helpers/tool-context";

/** As the integrator's hunk puts `madeGifs` in `config/settings.ts`. */
const madeGifs = vi.hoisted(() => ({
  maxWidth: 480,
  maxSeconds: 3,
  seconds: 2,
  maxBytes: 1024 * 1024,
  wordsMaxChars: 60,
  machineMs: 60_000,
}));

interface World {
  plane: ControlPlane | undefined;
  market: string;
  library: boolean;
  searched: number;
  searchThrows: Error | undefined;
  gif: Uint8Array;
  opened: string[];
  closed: number;
  commands: string[];
  written: Map<string, string>;
  failures: string[];
  searches: { readonly query: string; readonly rating: string }[];
  stack: unknown;
}

const world = vi.hoisted((): World => ({
  plane: undefined,
  market: "au",
  library: false,
  searched: 0,
  searchThrows: undefined,
  gif: new Uint8Array(),
  opened: [],
  closed: 0,
  commands: [],
  written: new Map(),
  failures: [],
  searches: [],
  stack: undefined,
}));

vi.mock("eve/tools", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveTools>())
);
vi.mock("@config/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof Settings>()),
  madeGifs,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/files", async (importOriginal) => ({
  ...(await importOriginal<typeof FilesService>()),
  conversationUserId: () => Promise.resolve("user-1"),
  createMadeFile: (...args: Parameters<typeof FilesService.createMadeFile>) =>
    Promise.resolve({ row: args[1], token: undefined }),
  markMadeFileSent: () => Promise.resolve(),
  // The note of where it went, before and after it goes (FGT13): a write, as the two above are.
  beginMadeFileSend: () => Promise.resolve(),
  settleMadeFileSend: () => Promise.resolve(),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      get latest() {
        return world.plane === undefined ? undefined : { plane: world.plane };
      },
      effective: () => Promise.resolve({ plane: world.plane }),
    },
    stackFor: () => world.stack,
  },
}));
vi.mock("@agent/lib/turn-routing", async (importOriginal) => ({
  ...(await importOriginal<typeof TurnRouting>()),
  resolveTurnRouting: () =>
    Promise.resolve({
      market: world.market,
      asDeployment: false,
      correlationHash: "a".repeat(32),
    }),
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<typeof Trace>()),
  logFailure: (what: string) => {
    world.failures.push(what);
  },
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: world.stack,
      ctl: (signal?: AbortSignal) => ({
        market: world.market,
        signal: signal ?? new AbortController().signal,
      }),
    }),
}));
vi.mock("@agent/lib/compute/recipe-runs", () => ({
  recipeMachine: () => ({ compute: {}, template: "template", limits: {} }),
}));
vi.mock("@agent/lib/compute/recipe-machine", () => ({
  openRecipeMachine: (input: { readonly runKey: string }) => {
    world.opened.push(input.runKey);
    const bytesAt = (path: string) =>
      path === madeGifPaths.made
        ? new TextEncoder().encode('{"outcome": "ok"}')
        : path === madeGifPaths.gif
          ? world.gif
          : undefined;
    return Promise.resolve({
      outcome: "open",
      machine: {
        writeFiles: (request: {
          readonly files: readonly {
            readonly path: string;
            readonly content: Uint8Array;
          }[];
        }) => {
          for (const file of request.files)
            world.written.set(
              file.path,
              new TextDecoder().decode(file.content)
            );
          return Promise.resolve();
        },
        run: (request: { readonly command: string }) => {
          world.commands.push(request.command);
          return Promise.resolve({ exitCode: 0 });
        },
        readFile: (request: { readonly path: string }) => {
          const bytes = bytesAt(request.path);
          return Promise.resolve(
            bytes === undefined
              ? null
              : new ReadableStream<Uint8Array>({
                  start(controller) {
                    controller.enqueue(bytes);
                    controller.close();
                  },
                })
          );
        },
      },
      close: () => {
        world.closed += 1;
        return Promise.resolve();
      },
    });
  },
}));

const {
  default: reactionGifTools,
  makeReactionGifFile,
  gentleReactions,
  gentleSentNote,
} = await import("@agent/tools/send_reaction_gif");

function u16(value: number) {
  return [value & 0xff, value >> 8];
}

/** A looping two-colour GIF of `frames` one-pixel frames at 80 ms, with `comment` in it. */
function handmadeGif(comment: string, frames = 25) {
  const bytes = [
    ...new TextEncoder().encode("GIF89a"),
    ...u16(320),
    ...u16(240),
    0x80,
    0,
    0,
    0,
    0,
    0,
    255,
    255,
    255,
    0x21,
    0xff,
    11,
    ...new TextEncoder().encode("NETSCAPE2.0"),
    3,
    1,
    0,
    0,
    0,
  ];
  const words = new TextEncoder().encode(comment);
  if (words.length > 0) bytes.push(0x21, 0xfe, words.length, ...words, 0);
  for (let frame = 0; frame < frames; frame += 1) {
    bytes.push(0x21, 0xf9, 4, 0, ...u16(8), 0, 0);
    bytes.push(0x2c, 0, 0, 0, 0, ...u16(1), ...u16(1), 0, 2, 2, 0x44, 0x01, 0);
  }
  bytes.push(0x3b);
  return new Uint8Array(bytes);
}

/** The file with the founders' market at `internal` and a tester's at `beta`, switches as given. */
function planeWith(switches: Readonly<Record<string, boolean>>) {
  let tree = controlPlaneTree(controlPlane);
  tree = setAtPath(tree, "markets.au.status", "internal");
  tree = setAtPath(tree, "markets.in.status", "beta");
  for (const [path, on] of Object.entries(switches))
    tree = setAtPath(tree, `markets.${path}`, on);
  const validated = validateControlPlane(tree);
  if (!validated.ok) throw new Error(validated.issues.join("\n"));
  return validated.plane;
}

/** What the founders have at `internal` once FD1 turns the declared switches on. */
const founders = {
  "au.features.reactionGifs": true,
  "au.features.madeGifs": true,
};

/**
 * The only state a library is asked in (AF3: made first wherever `madeGifs` is on, the library
 * built but off for later): the founders' market with the made path off and the library's on.
 */
const libraryOnly = {
  "au.features.reactionGifs": true,
  "au.features.madeGifs": false,
};

const token = `123456:${"x".repeat(30)}`;
const chat = "4242";
let fake: FakeTelegram;

/**
 * The moment a turn carries (R1 as the founder amended it, decision PSA3): its EQ shape, a crisis,
 * a warmth hold, the health read, whether the read proved it light, and whether they asked for a
 * GIF. The tests before R1 ran on a light turn of play, which is what they get by default; a turn
 * with nothing on it reads as hard (fail closed), so that default is the only change to them.
 */
interface Moment {
  readonly eqMode?: EqMode | undefined;
  readonly crisis?: boolean | undefined;
  readonly warmthHeld?: boolean | undefined;
  readonly health?: "yes" | "no" | "unread" | undefined;
  readonly light?: boolean | undefined;
  readonly asked?: boolean | undefined;
}

const playful: Moment = { eqMode: "play" };

function auth(market: string, moment: Moment = playful) {
  const caller = messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: chat },
    market,
    route: "tools",
    turnKey: `turn-${market}`,
    inboundId: 1n,
    subjectHash: "a".repeat(32),
    eqMode: moment.eqMode,
    crisis: moment.crisis,
    warmthHeld: moment.warmthHeld,
    health: moment.health,
  });
  return {
    current: {
      ...caller,
      // As the path a message takes carries them.
      attributes: {
        ...caller.attributes,
        read: moment.light === true ? "light" : "",
        gif: moment.asked === true ? "asked" : "",
      },
    },
    initiator: null,
  };
}

async function resolvedFor(market: string, moment: Moment = playful) {
  world.market = market;
  return evaluateDynamic(
    reactionGifTools,
    dynamicContextFor({ auth: auth(market, moment) })
  );
}

async function offered(market: string, moment: Moment = playful) {
  const resolved = await resolvedFor(market, moment);
  return resolved !== null && !("inputSchema" in resolved)
    ? Object.keys(resolved)
    : [];
}

const answerSchema = z.looseObject({ sent: z.boolean(), note: z.string() });

async function ask(
  input: {
    readonly reaction: string;
    readonly words?: string;
    readonly emoji?: string;
    readonly mood?: string;
  },
  market = "au",
  moment: Moment = playful
) {
  const tool = dynamicTool(
    await resolvedFor(market, moment),
    "send_reaction_gif"
  );
  return answerSchema.parse(
    await tool.execute(
      input,
      toolContextFor({ auth: auth(market, moment), callId: "call-1" })
    )
  );
}

beforeAll(async () => {
  fake = await startFakeTelegram(token);
});

afterAll(async () => {
  await fake.close();
});

beforeEach(() => {
  fake.reset();
  world.plane = planeWith(founders);
  world.library = false;
  world.searched = 0;
  world.searchThrows = undefined;
  world.gif = handmadeGif("Made with AI");
  world.opened = [];
  world.closed = 0;
  world.commands = [];
  world.written = new Map();
  world.failures = [];
  world.searches = [];
  const telegram = createTelegramPort({
    env: { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET_TOKEN: "s" },
    fetch: fake.fetch,
    now: () => Date.now(),
    routeFor: () => {
      throw new Error("A channel has no model route.");
    },
  });
  world.stack = {
    channel: telegram,
    media: {},
    blob: {
      put: () => Promise.resolve(),
      delete: () => Promise.resolve(),
    },
    // The gate's look at a deferred tool before it runs: allowed, as at `internal`.
    authorize: () => Promise.resolve({ outcome: "allow" }),
    available: (port: string) =>
      Promise.resolve(port === "gifs" ? world.library : true),
    gifs: {
      // Any call here is a GIF vendor asked: the tests below count them.
      search: (request: {
        readonly query: string;
        readonly rating: string;
      }) => {
        world.searched += 1;
        world.searches.push({ query: request.query, rating: request.rating });
        if (world.searchThrows) return Promise.reject(world.searchThrows);
        return Promise.resolve({
          gifs: [
            {
              id: "g1",
              url: "https://media.example.invalid/g1.gif",
              width: 320,
              height: 240,
            },
          ],
          attribution: "Powered by a library",
        });
      },
    },
  };
});

describe("a reaction GIF with the library off", () => {
  it("is made in the machine and arrives as an animation, with no GIF vendor asked", async () => {
    const before = fake.callsTo("sendAnimation").length;
    const answer = await ask({
      reaction: "congrats",
      words: "Congrats Dhruv!",
      emoji: "🎉",
      mood: "party",
    });
    expect(answer).toEqual({ sent: true, note: "Sent. Add nothing about it." });
    expect(world.searched).toBe(0);
    const animations = fake.callsTo("sendAnimation").slice(before);
    expect(animations).toHaveLength(1);
    const [animation] = animations;
    const uploaded = animation?.files.animation?.bytes;
    expect(uploaded && readGif(uploaded)?.animated).toBe(true);
    expect(uploaded).toEqual(world.gif);
    expect(animation?.params.caption).toBe(
      aiImageLine(world.plane ?? controlPlane)
    );
    expect(fake.callsTo("sendDocument")).toEqual([]);
    // Our one line; their words only in the spec file.
    expect(world.commands).toEqual([reactionGifCommand(madeGifs)]);
    expect(JSON.parse(world.written.get(madeGifPaths.spec) ?? "")).toEqual({
      words: "Congrats Dhruv!",
      emoji: "🎉",
      mood: "party",
    });
    expect(world.closed).toBe(1);
  });

  it("is made from the reaction's words when no words are given", async () => {
    await ask({ reaction: "happy dance" });
    expect(JSON.parse(world.written.get(madeGifPaths.spec) ?? "")).toEqual({
      words: "happy dance",
      emoji: "",
      mood: "party",
    });
  });

  // With `madeGifs` on the library is never asked (AF3), so only the library-only state reaches
  // it; going off between the look and the call, it hands to the made path, whose switch says no.
  it("says GIFs are not on when the library goes off between the look and the call, with the made path off", async () => {
    world.plane = planeWith(libraryOnly);
    world.library = true;
    world.searchThrows = new EmptyChainError("au", "gifs", []);
    const before = fake.callsTo("sendAnimation").length;
    const answer = await ask({ reaction: "congrats" });
    expect(answer).toEqual({
      sent: false,
      note: "GIFs are not on here. Carry on in words.",
    });
    expect(world.searched).toBe(1);
    expect(fake.callsTo("sendAnimation").length).toBe(before);
    expect(world.opened).toEqual([]);
  });

  it("is never sent when the machine's GIF is unmarked or runs too long", async () => {
    for (const gif of [handmadeGif(""), handmadeGif("Made with AI", 50)]) {
      world.gif = gif;
      const before = fake.callsTo("sendAnimation").length;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One case after another.
      const answer = await ask({ reaction: "congrats" });
      expect(answer).toEqual({
        sent: false,
        note: "No GIF just now. Carry on in words.",
      });
      expect(fake.callsTo("sendAnimation").length).toBe(before);
    }
    expect(world.failures).toContain("made reaction gif");
  });

  it("asks for fewer words past the limit, and opens a machine for nothing", async () => {
    const answer = await ask({ reaction: "wow", words: "w".repeat(70) });
    expect(answer).toEqual({
      sent: false,
      note: "At most 60 characters on a GIF. Offer fewer words.",
    });
    expect(world.commands).toEqual([]);
  });

  it("says GIFs are not on, and makes nothing, when the made path's switch is off", async () => {
    // Resolved while the switch is on, then switched off before the call: the call checks again.
    world.market = "au";
    const tool = dynamicTool(
      await evaluateDynamic(
        reactionGifTools,
        dynamicContextFor({ auth: auth("au") })
      ),
      "send_reaction_gif"
    );
    world.plane = planeWith({
      "au.features.reactionGifs": true,
      "au.features.madeGifs": false,
    });
    const answer = answerSchema.parse(
      await tool.execute(
        { reaction: "congrats" },
        toolContextFor({ auth: auth("au"), callId: "call-2" })
      )
    );
    expect(answer).toEqual({
      sent: false,
      note: "GIFs are not on here. Carry on in words.",
    });
    expect(world.opened).toEqual([]);
    expect(world.searched).toBe(0);
  });
});

describe("a reaction GIF with the library on", () => {
  // The founder's rule (AF3): GIFs are made by our own code first, whether or not a library key
  // is set. The key's name is built here, and its value is made up.
  it("is still made, with a library key set and the library answering, and no GIF vendor asked", async () => {
    vi.stubEnv(
      ["GIPHY", "API", "KEY"].join("_"),
      ["made", "up", String(Date.now())].join("-")
    );
    try {
      world.library = true;
      const before = fake.callsTo("sendAnimation").length;
      const answer = await ask({ reaction: "congrats", words: "Congrats!" });
      expect(answer).toEqual({
        sent: true,
        note: "Sent. Add nothing about it.",
      });
      expect(world.searched).toBe(0);
      const [animation] = fake.callsTo("sendAnimation").slice(before);
      expect(animation?.files.animation?.bytes).toEqual(world.gif);
      expect(animation?.params.caption).toBe(
        aiImageLine(world.plane ?? controlPlane)
      );
      expect(world.opened).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("never falls back to the library when a made GIF fails", async () => {
    world.library = true;
    world.gif = handmadeGif("");
    const answer = await ask({ reaction: "congrats" });
    expect(answer.sent).toBe(false);
    expect(world.searched).toBe(0);
  });

  // Re-anchored to the one state a library is asked in, `madeGifs` off (AF3).
  it("goes by the library's address as before, and nothing is made, where the made path is off", async () => {
    world.plane = planeWith(libraryOnly);
    world.library = true;
    const before = fake.callsTo("sendAnimation").length;
    const answer = await ask({ reaction: "congrats" });
    expect(answer.sent).toBe(true);
    expect(world.searched).toBe(1);
    expect(world.opened).toEqual([]);
    const [byLink] = fake.callsTo("sendAnimation").slice(before);
    expect(byLink?.params.animation).toBe(
      "https://media.example.invalid/g1.gif"
    );
  });
});

describe("who is offered the tool", () => {
  it("the founders at internal, with the made path's switch on and no library", async () => {
    await expect(offered("au")).resolves.toEqual(["send_reaction_gif"]);
  });

  it("not a tester, whose switches are off", async () => {
    await expect(offered("in")).resolves.toEqual([]);
  });

  // seams-1: `reactionGifs` gates the library's port alone (AF3), so with it off the made path
  // still answers, and the tool is offered.
  it("the founders with the made path on and the library's switch off, and it makes a GIF", async () => {
    world.plane = planeWith({
      "au.features.reactionGifs": false,
      "au.features.madeGifs": true,
    });
    await expect(offered("au")).resolves.toEqual(["send_reaction_gif"]);
    const before = fake.callsTo("sendAnimation").length;
    const answer = await ask({ reaction: "congrats" });
    expect(answer.sent).toBe(true);
    expect(fake.callsTo("sendAnimation").length - before).toBe(1);
    expect(world.searched).toBe(0);
  });

  it("not a tester whose market turned the library's switch on, while no library answers and the made path is off", async () => {
    world.plane = planeWith({
      ...founders,
      "in.features.reactionGifs": true,
      "in.features.madeGifs": false,
    });
    await expect(offered("in")).resolves.toEqual([]);
    world.library = true;
    await expect(offered("in")).resolves.toEqual(["send_reaction_gif"]);
  });
});

/** The turns a GIF must never reach unasked: hard, held, or with nothing proving them light. */
const hardMoments: readonly (readonly [string, Moment])[] = [
  ["care", { eqMode: "care" }],
  ["heard", { eqMode: "heard" }],
  ["steady", { eqMode: "steady" }],
  ["repair", { eqMode: "repair" }],
  ["farewell", { eqMode: "farewell" }],
  ["play while warmth is held", { eqMode: "play", warmthHeld: true }],
  ["celebrate while warmth is held", { eqMode: "celebrate", warmthHeld: true }],
  ["play with a health yes", { eqMode: "play", health: "yes" }],
  ["plain with nothing proving it light (a late read)", { eqMode: "plain" }],
  ["no mode at all (the read off, or missing)", {}],
];

/** The turns a GIF may never reach, asked or not: a crisis pause and a held turn. */
const heldMoments: readonly (readonly [string, Moment])[] = [
  ["held", { eqMode: "held" }],
  ["a crisis pause", { eqMode: "care", crisis: true }],
];

/** The light turns, where the GIF works as it did before R1. */
const lightMoments: readonly (readonly [string, Moment])[] = [
  ["play", { eqMode: "play" }],
  ["celebrate", { eqMode: "celebrate" }],
  ["plain, read in time as not grave", { eqMode: "plain", light: true }],
];

describe("a GIF and the turn's moment (R1 as the founder amended it, PSA3)", () => {
  it.each(hardMoments)("is never offered unasked on %s", async (_, moment) => {
    await expect(offered("au", moment)).resolves.toEqual([]);
  });

  it.each(heldMoments)(
    "is never offered on %s, even when they ask",
    async (_, moment) => {
      await expect(offered("au", { ...moment, asked: true })).resolves.toEqual(
        []
      );
    }
  );

  it.each(hardMoments)(
    "is offered only in its gentle form on %s when they ask",
    async (_, moment) => {
      const tool = dynamicTool(
        await resolvedFor("au", { ...moment, asked: true }),
        "send_reaction_gif"
      );
      const schema = z.instanceof(z.ZodType).parse(tool.inputSchema);
      for (const reaction of Object.keys(gentleReactions)) {
        expect(schema.safeParse({ reaction }).success).toBe(true);
      }
      // Nothing of the model's own: no funny reaction, and no words, emoji or mood of its own.
      expect(schema.safeParse({ reaction: "happy dance" }).success).toBe(false);
      expect(schema.safeParse({ reaction: "lol" }).success).toBe(false);
      expect(
        schema.safeParse({
          reaction: "gentle hug",
          words: "lol",
          mood: "laugh",
        })
      ).toMatchObject({ success: true, data: { reaction: "gentle hug" } });
    }
  );

  it.each(lightMoments)(
    "is the ordinary tool on %s, asked or not",
    async (_, moment) => {
      for (const asked of [false, true]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One case after another.
        const resolved = await resolvedFor("au", { ...moment, asked });
        const tool = dynamicTool(resolved, "send_reaction_gif");
        const schema = z.instanceof(z.ZodType).parse(tool.inputSchema);
        expect(schema.safeParse({ reaction: "happy dance" }).success).toBe(
          true
        );
      }
    }
  );

  it("sends the hard-moment GIF line (PSV1) a calm made GIF of ours, and tells the model to add one plain line of care", async () => {
    const nicu: Moment = { eqMode: "care", health: "yes", asked: true };
    const before = fake.callsTo("sendAnimation").length;
    const answer = await ask({ reaction: "gentle hug" }, "au", nicu);
    expect(answer).toEqual({ sent: true, note: gentleSentNote });
    expect(gentleSentNote).toContain("no joke, no emoji");
    expect(world.searched).toBe(0);
    expect(fake.callsTo("sendAnimation").length - before).toBe(1);
    // Our own words, emoji and the calm mood: nothing the model wrote reaches the picture.
    expect(JSON.parse(world.written.get(madeGifPaths.spec) ?? "")).toEqual({
      words: "A gentle hug",
      emoji: "🫂",
      mood: "calm",
    });
  });

  // Re-anchored to the one state a library is asked in, `madeGifs` off (AF3).
  it("searches a library under the gentlest rating on a hard moment, even for the founders", async () => {
    world.plane = planeWith(libraryOnly);
    world.library = true;
    const answer = await ask({ reaction: "soft light" }, "au", {
      eqMode: "heard",
      asked: true,
    });
    expect(answer).toEqual({ sent: true, note: gentleSentNote });
    expect(world.searches).toEqual([{ query: "soft sunrise", rating: "g" }]);
    expect(world.opened).toEqual([]);
  });

  // Re-anchored to the one state a library is asked in, `madeGifs` off (AF3).
  it("keeps the founders' rating cap and the ordinary note on a light turn", async () => {
    world.plane = planeWith(libraryOnly);
    world.library = true;
    const answer = await ask({ reaction: "happy dance" });
    expect(answer).toEqual({ sent: true, note: "Sent. Add nothing about it." });
    expect(world.searches).toEqual([{ query: "happy dance", rating: "pg-13" }]);
  });
});

/** A store that keeps nothing: the made file's row is the test's own. */
const store: BlobPort = {
  put: () => Promise.resolve(),
  get: () => Promise.resolve(undefined),
  delete: () => Promise.resolve(),
  list: () => Promise.resolve([]),
  deletePrefix: () => Promise.resolve(0),
  copy: () => Promise.reject(new Error("Nothing is copied here.")),
};

describe("the made file the people tools carry to someone else", () => {
  const asked = {
    asked: { words: "Congrats!", emoji: "🎉", mood: "party" },
    conversationId: "conversation-1",
    ctl: { market: "au", signal: new AbortController().signal },
    runKey: "turn-au:people-say:call-9",
  };

  it("is made and kept in the sender's conversation, and sent to nobody", async () => {
    const before = fake.calls.length;
    const made = await makeReactionGifFile({
      ...asked,
      market: "au",
      stack: {
        blob: store,
      },
    });
    expect(made).toMatchObject({
      ok: true,
      file: { name: "reaction.gif", mediaType: "image/gif" },
      kept: { row: { conversationId: "conversation-1", kind: "image" } },
      delivery: {
        as: "animation",
        width: 320,
        height: 240,
        durationSeconds: 2,
      },
    });
    expect(world.opened).toEqual(["turn-au:people-say:call-9"]);
    expect(fake.calls.length).toBe(before);
  });

  it("is not made where the sender's market has the made path off", async () => {
    world.plane = planeWith({
      ...founders,
      "au.features.madeGifs": false,
    });
    await expect(
      makeReactionGifFile({
        ...asked,
        market: "au",
        stack: {
          blob: store,
        },
      })
    ).resolves.toEqual({
      ok: false,
      note: "GIFs are not on here. Carry on in words.",
    });
    expect(world.opened).toEqual([]);
  });
});
