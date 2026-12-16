/**
 * The figures of a file the coordinator makes, the simple design (decisions MFF1 to MFF5), through
 * the real `make_document` on a person's turn, drawn and read back by the real local documents
 * adapter and sent by the real `sendMadeFile` to a fake chat that keeps each caption. What the
 * session's record holds is set per case; the look over a deck is a fake that finds nothing, so no
 * browser starts and no paid call runs. Made-up people and figures throughout.
 *
 * Before: a figure nothing on record states held the file for two rounds and then for good; their
 * figures written "1.200" or "1 200" and the files they sent backed nothing; a Word file's or a PDF's
 * prose and the caption were never traced; and a file that went never said what nothing backed.
 */
import type * as EveTools from "eve/tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as Buyer from "@agent/lib/commerce/buyer";
import type * as Files from "@agent/lib/documents/files";
import type * as FileRows from "@db/services/files";
import type * as Taint from "@agent/lib/messaging/taint";
import type * as Start from "@agent/lib/orchestration/start";
import type { JsonValue } from "@core/control-plane/types";
import type {
  ConversationRef,
  OutFile,
  SendFileOptions,
} from "@core/ports/channel";
import { documentFrameClose, documentFrameOpen } from "@core/media/notes";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";
import type { RenderCardRequest } from "@core/ports/browser";
import type { DecideRequest } from "@core/ports/llm";
import plane from "@config/control-plane";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
} from "@tests/helpers/dynamic";

// No database: a read that cannot connect fails at once (decision IC2).
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

vi.setConfig({ testTimeout: 30_000 });

interface OnRecord {
  readonly own: string;
  /** Digit tokens the read digest holds. */
  readonly digest: readonly string[];
  readonly unseen: boolean;
}

interface World {
  record: OnRecord;
  /** How many more looks at a deck find a fault. */
  lookFaults: number;
  /** Each caption the chat was sent a file with. */
  readonly captions: (string | undefined)[];
}

const world = vi.hoisted((): World => ({
  record: { own: "", digest: [], unseen: false },
  lookFaults: 0,
  captions: [],
}));

vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(fn: T) => fn,
}));
vi.mock("@agent/lib/commerce/buyer", async (importOriginal) => ({
  ...(await importOriginal<typeof Buyer>()),
  featureOn: (_market: string, feature: string) => feature === "officeExtras",
}));
vi.mock("@compose/production", async () => {
  const { default: control } = await import("@config/control-plane");
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    productionComposition: {
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane: control, signoffs: [] }) },
    },
  };
});
vi.mock("@db/services/files", async (importOriginal) => ({
  ...(await importOriginal<typeof FileRows>()),
  conversationUserId: async () => "user-figures",
}));
vi.mock("@agent/lib/messaging/taint", async (importOriginal) => ({
  ...(await importOriginal<typeof Taint>()),
  wordsOnRecord: async () => {
    const { record } = world;
    return {
      own: record.own,
      forwarded: "",
      heard: "",
      inRead: (token: string) => record.digest.includes(token),
      readAnything: record.digest.length > 0 || record.unseen,
      unseen: record.unseen,
    };
  },
}));
vi.mock("@agent/lib/pages/zone", () => ({
  pageZoneOf: async () => "Australia/Sydney",
}));
vi.mock("@agent/lib/teams/kits", () => ({
  brandLookFor: async () => undefined,
}));
vi.mock("@agent/lib/orchestration/start", () => ({
  withJobsAnswered: (async (_turn, _call, output) =>
    output) satisfies typeof Start.withJobsAnswered,
}));
// Nothing is kept, so the real send goes straight to the chat with no row to note it on.
vi.mock("@agent/lib/documents/files", async (importOriginal) => ({
  ...(await importOriginal<typeof Files>()),
  keepMadeFile: async () => undefined,
}));
vi.mock("@agent/lib/turn-stack", () => {
  const document = createLocalDocumentsPort();
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  return {
    turnStack: async () => ({
      ctl: () => ({ market: "au", signal: new AbortController().signal }),
      stack: {
        document,
        media: {},
        channel: {
          capabilities: async () => ({ thumbnail: "none" }),
          sendFile: async (
            _conversation: ConversationRef,
            _file: OutFile,
            options: SendFileOptions
          ) => {
            world.captions.push(options.caption);
            return { mode: "native" };
          },
        },
        browser: {
          renderCard: async (request: RenderCardRequest) => ({
            bytes: png,
            mediaType: "image/png",
            width: request.width,
            height: request.maxHeight,
          }),
        },
        llm: {
          // The deck's look: every picture clean, a sure no on each question, unless a case asks
          // for a look that finds a fault.
          decide: async (request: DecideRequest) => {
            const fault = world.lookFaults > 0;
            if (fault) world.lookFaults -= 1;
            return {
              answers: request.questions.map((question) => ({
                id: question.id,
                value: fault && question.id === "cut_off",
                probability: fault && question.id === "cut_off" ? 0.97 : 0.04,
              })),
              usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
            };
          },
        },
      },
    }),
  };
});

const { default: documents } = await import("@agent/tools/documents");

const { notDoubleCheckedAll, notDoubleCheckedSome } = plane.copy.tasks;
const markers = [notDoubleCheckedAll, notDoubleCheckedSome];

let turns = 0;

const theirMessage = (text: string) => ({
  role: "user",
  content: [{ type: "text", text }],
});
const ourMessage = (text: string) => ({
  role: "assistant",
  content: [{ type: "text", text }],
});
/** A file they sent, framed as our reader frames one. */
const theirFile = (name: string, words: string, ask = "") =>
  theirMessage(
    `They attached a file called "${name}".\n${documentFrameOpen}\n${words}\n${documentFrameClose}\n${ask}`
  );

const resultSchema = z.looseObject({
  made: z.boolean(),
  sent: z.boolean().optional(),
  note: z.string().optional(),
  design: z.array(z.string()).optional(),
  design_advice: z.string().optional(),
});

/** One call of `make_document` on a turn of its own, in a chat of its own unless one is named. */
async function make(
  input: Readonly<Record<string, JsonValue>>,
  messages: readonly unknown[] = [],
  chat?: number
) {
  turns += 1;
  const auth = {
    current: messagingAuth({
      userId: "user-figures",
      channel: "simulator",
      conversationId: `conversation-figures-${String(chat ?? turns)}`,
      conversation: { channel: "simulator", conversationId: "thread-figures" },
      market: "au",
      route: "tools",
      turnKey: `turn-figures-${String(turns)}`,
      inboundId: 1n,
      subjectHash: "abcdefabcdefabcd",
    }),
    initiator: null,
  };
  const context = dynamicContextFor({ auth });
  const tool = dynamicTool(
    await evaluateDynamic(documents, context),
    "make_document"
  );
  const schema: unknown = tool.inputSchema;
  if (!(schema instanceof z.ZodType)) throw new Error("not a zod schema");
  return resultSchema.parse(
    await tool.execute(
      schema.parse(input),
      // SAFETY: the tool reads the session's auth, the call's id and the messages it was given.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields the tool reads.
      {
        ...context,
        messages,
        callId: `call-${String(turns)}`,
        abortSignal: new AbortController().signal,
      } as never
    )
  );
}

/** How many times the marker lines are in a caption, and whether one is its last line. */
function marking(caption: string | undefined) {
  const text = caption ?? "";
  const count = markers.reduce(
    (sum, marker) => sum + text.split(marker).length - 1,
    0
  );
  const last = text.split("\n").at(-1) ?? "";
  return { count, last };
}

const sheetOf = (rows: readonly (readonly (string | number)[])[]) => ({
  format: "xlsx",
  title: "Monthly budget",
  caption: "Your monthly budget",
  sheets: [
    {
      name: "Budget",
      columns: [{ header: "Item" }, { header: "Amount" }],
      rows: rows.map((row) => [...row]),
    },
  ],
});

const budgetSheet = sheetOf([
  ["Rent", 1200],
  ["Food", 400],
  ["Transport", 90],
  ["Total", 1690],
]);

const deckOf = (figure: string, caption = "Build versus buy") => ({
  format: "pptx",
  title: "Build versus buy",
  caption,
  slides_asked: 1,
  slides: [
    {
      title: "What it costs",
      stats: [{ value: figure, label: "a year to build" }],
    },
  ],
});

const proseOf = (format: "docx" | "pdf", text: string) => ({
  format,
  title: "Sales note",
  caption: "Your sales note",
  blocks: [{ type: "paragraph", text }],
});

beforeEach(() => {
  world.record = { own: "", digest: [], unseen: false };
  world.lookFaults = 0;
  world.captions.length = 0;
});

describe("their own numbers go unmarked (MFF4)", () => {
  it.each([
    ["as digits", "Make a budget sheet: rent 1200, food 400, transport 90"],
    [
      "with a dot for thousands",
      "Budget bitte: Miete 1.200, Essen 400, Fahrt 90",
    ],
    [
      "with a space for thousands",
      "Budget: loyer 1 200, nourriture 400, transport 90",
    ],
    ["in Devanagari digits", "बजट बनाओ: किराया १२००, खाना ४००, यात्रा ९०"],
  ])("a sheet from a typed budget %s", async (_case, own) => {
    world.record = { own, digest: [], unseen: false };
    const result = await make(budgetSheet);
    expect(result).toMatchObject({ made: true, sent: true });
    expect(world.captions).toEqual(["Your monthly budget"]);
    expect(result.design_advice).toBeUndefined();
  });

  it("a sheet from a file they sent two sends ago", async () => {
    // A sent document leaves no words on record: before, every figure was untraced.
    world.record = {
      own: "Make a budget sheet from my first file",
      digest: [],
      unseen: true,
    };
    const result = await make(budgetSheet, [
      theirFile("budget.csv", "Item,Amount\nRent,1200\nFood,400\nTransport,90"),
      ourMessage("Got it."),
      theirFile("menu.pdf", "Lunch menu\nSoup 12\nSalad 14"),
      ourMessage("Noted."),
      theirMessage("Make a budget sheet from my first file"),
    ]);
    expect(result).toMatchObject({ made: true, sent: true });
    expect(world.captions).toEqual(["Your monthly budget"]);
    expect(result.design_advice).toBeUndefined();
  });
});

describe("a figure a read states goes unmarked, as the base's digest holds it", () => {
  it("on a deck, its caption saying it too", async () => {
    world.record = {
      own: "Make a slide on building it ourselves",
      digest: ["9800"],
      unseen: false,
    };
    const result = await make(
      deckOf("$9,800", "Build versus buy: $9,800 a year to build")
    );
    expect(result).toMatchObject({ made: true, sent: true });
    expect(world.captions).toEqual([
      "Build versus buy: $9,800 a year to build",
    ]);
  });
});

describe("a figure nothing states is told once, then goes marked (MFF1, MFF3)", () => {
  it.each([
    ["a sheet", sheetOf([["Licences", 7350]]), "sheet Budget"],
    ["a deck", deckOf("$9,800"), 'the slide "What it costs"'],
    [
      "a Word file",
      proseOf("docx", "The pipeline holds $18,900."),
      "the document",
    ],
    ["a PDF", proseOf("pdf", "The pipeline holds $18,900."), "the document"],
  ])("%s", async (_case, input, where) => {
    world.record = { own: "Make it", digest: [], unseen: false };
    const first = await make(input);
    expect(first).toMatchObject({ made: false });
    expect(first.design).toEqual(["invented_number"]);
    expect(first.note).toContain("(round 1 of 1)");
    expect(first.note).toContain(`1. ${where}: `);
    expect(world.captions).toEqual([]);
    const second = await make(input, [], turns);
    expect(second).toMatchObject({ made: true, sent: true });
    expect(second.design).toBeUndefined();
    expect(world.captions).toHaveLength(1);
    const { count, last } = marking(world.captions[0]);
    expect(count).toBe(1);
    expect(last).toBe(notDoubleCheckedAll);
    expect(world.captions[0]).toBe(`${input.caption}\n\n${last}`);
  });

  it("some of it, where other figures in it stood", async () => {
    world.record = {
      own: "Write up our sales: March was $4,210",
      digest: [],
      unseen: false,
    };
    const input = proseOf(
      "pdf",
      "Sales reached $4,210 in March, and the pipeline holds $18,900."
    );
    expect((await make(input)).design).toEqual(["invented_number"]);
    expect(await make(input, [], turns)).toMatchObject({ sent: true });
    expect(world.captions).toEqual([
      `Your sales note\n\n${notDoubleCheckedSome}`,
    ]);
  });

  it("a figure that cannot be traced either way is never sent back, only marked", async () => {
    // They sent a photo: nothing can be proved invented, and nothing backs the figure.
    world.record = { own: "Make it a slide", digest: [], unseen: true };
    const result = await make(deckOf("$9,800"));
    expect(result).toMatchObject({ made: true, sent: true });
    expect(result.design_advice).toBe(
      "1 figures could not be traced either way."
    );
    expect(world.captions).toEqual([
      `Build versus buy\n\n${notDoubleCheckedAll}`,
    ]);
  });
});

describe("Word prose and the caption are traced (MFF5)", () => {
  it("a Word file's figure is told", async () => {
    world.record = { own: "Write me a note", digest: [], unseen: false };
    const result = await make(
      proseOf("docx", "Revenue this quarter was $52,400.")
    );
    expect(result.design).toEqual(["invented_number"]);
    expect(result.note).toContain("$52,400");
  });

  it("the caption's figure is told, though the sheet's are theirs", async () => {
    world.record = {
      own: "Make a budget sheet: rent 1200, food 400, transport 90",
      digest: [],
      unseen: false,
    };
    const result = await make({
      ...budgetSheet,
      caption: "Your budget comes to $2,350 a month",
    });
    expect(result.design).toEqual(["invented_number"]);
    expect(result.note).toContain("1. the caption: $2,350");
  });
});

describe("the file is never held by this check (MFF1)", () => {
  it("a figure kept after its round goes with the file, where before the third call held it for good", async () => {
    world.record = { own: "Make a slide", digest: [], unseen: false };
    const results = [await make(deckOf("$9,800"))];
    const chat = turns;
    results.push(await make(deckOf("$9,800"), [], chat));
    results.push(await make(deckOf("$9,800"), [], chat));
    expect(results.map((result) => result.made)).toEqual([false, true, false]);
    for (const result of results) {
      expect(result.note ?? "").not.toMatch(/kept failing its design check/u);
    }
    // The third is a new file in the chat: its own round, and then it goes too.
    expect(results[2]?.design).toEqual(["invented_number"]);
    expect(await make(deckOf("$9,800"), [], chat)).toMatchObject({
      sent: true,
    });
    expect(world.captions).toEqual([
      `Build versus buy\n\n${notDoubleCheckedAll}`,
      `Build versus buy\n\n${notDoubleCheckedAll}`,
    ]);
  });
});

describe("the bound", () => {
  it("a tool result with a picture part and a 400,000-character read, and a file of theirs as long, finish in time", async () => {
    world.record = {
      own: "Make a budget sheet from my file",
      digest: [],
      unseen: true,
    };
    const run = "iVBORw0KGgo".repeat(36_364).slice(0, 400_000);
    const started = performance.now();
    const result = await make(budgetSheet, [
      theirFile(
        "budget.csv",
        `${run}\nItem,Amount\nRent,1200\nFood,400\nTransport,90`
      ),
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "read-1",
            toolName: "web_fetch",
            output: {
              type: "content",
              value: [
                { type: "text", text: "9".repeat(400_000) },
                { type: "image-data", data: run, mediaType: "image/png" },
              ],
            },
          },
        ],
      },
      theirMessage("Make a budget sheet from my file"),
    ]);
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(result).toMatchObject({ made: true, sent: true });
    expect(world.captions).toEqual(["Your monthly budget"]);
  });
});

// The fix round's cases (decisions MFF8 to MFF13): each failed on e833689fc but the lint one,
// which pins a path no test ran.

describe("a total the caption works out from the file's own figures goes plain (MFF8)", () => {
  it("on the first call, unmarked", async () => {
    world.record = {
      own: "Make a budget sheet: rent 1200, food 400, transport 90",
      digest: [],
      unseen: false,
    };
    const result = await make({
      ...budgetSheet,
      caption: "Your budget comes to $1,690 a month",
    });
    expect(result).toMatchObject({ made: true, sent: true });
    expect(world.captions).toEqual(["Your budget comes to $1,690 a month"]);
  });

  // The caption is a page's kind of group (`prose`), so its total stands; read as a slide's it would
  // be only untraced, and after a photo or a document they sent, marked (the fix check's CF1-3).
  it("after a photo or a document they sent too, unmarked", async () => {
    world.record = {
      own: "Make a budget sheet: rent 1200, food 400, transport 90",
      digest: [],
      unseen: true,
    };
    const result = await make({
      ...budgetSheet,
      caption: "Your budget comes to $1,690 a month",
    });
    expect(result).toMatchObject({ made: true, sent: true });
    expect(world.captions).toEqual(["Your budget comes to $1,690 a month"]);
  });
});

describe("the marker is earned (MFF11)", () => {
  it("a short figure after a text read, which the digest cannot hold, goes unmarked", async () => {
    world.record = {
      own: "Make a slide on our growth",
      digest: ["1234"],
      unseen: false,
    };
    const result = await make(deckOf("42%"));
    expect(result).toMatchObject({ made: true, sent: true });
    expect(result.design_advice).toBe(
      "1 figures could not be traced either way."
    );
    expect(world.captions).toEqual(["Build versus buy"]);
  });
});

describe("the telling is the file's own, once (MFF12)", () => {
  it("another file in the same chat is told of its own figure", async () => {
    world.record = { own: "Make it", digest: [], unseen: false };
    const chat = turns + 1;
    const first = await make(sheetOf([["Licences", 7350]]), [], chat);
    expect(first.design).toEqual(["invented_number"]);
    const other = await make(
      { ...sheetOf([["Seats", 4820]]), title: "Seats plan" },
      [],
      chat
    );
    expect(other).toMatchObject({ made: false });
    expect(other.design).toEqual(["invented_number"]);
    expect(world.captions).toEqual([]);
  });

  it("a deck its look sends back is not told its figure again", async () => {
    world.record = { own: "Make a slide", digest: [], unseen: false };
    const chat = turns + 1;
    const told = await make(deckOf("$9,800"), [], chat);
    expect(told.design).toEqual(["invented_number"]);
    world.lookFaults = 1;
    const looked = await make(deckOf("$9,800"), [], chat);
    expect(looked).toMatchObject({ made: false });
    expect(looked.design).not.toContain("invented_number");
    const sent = await make(deckOf("$9,800"), [], chat);
    expect(sent).toMatchObject({ made: true, sent: true });
    expect(world.captions).toEqual([
      `Build versus buy\n\n${notDoubleCheckedAll}`,
    ]);
  });

  it("with a lint finding in the same call: told in the lint's rounds, then sent marked", async () => {
    world.record = { own: "Make a slide", digest: [], unseen: false };
    const chat = turns + 1;
    const unfinished = {
      ...deckOf("$9,800"),
      slides: [
        {
          title: "What it costs [your company]",
          stats: [{ value: "$9,800", label: "a year to build" }],
        },
      ],
    };
    const first = await make(unfinished, [], chat);
    expect(first.design).toEqual(
      expect.arrayContaining(["placeholder", "invented_number"])
    );
    expect(first.note).toContain("(round 1 of 2)");
    const second = await make(deckOf("$9,800"), [], chat);
    expect(second).toMatchObject({ made: true, sent: true });
    expect(world.captions).toEqual([
      `Build versus buy\n\n${notDoubleCheckedAll}`,
    ]);
  });
});

describe("what the model is told about a figure (MFF13)", () => {
  it("that a right one may stay and goes marked, and after, that the caption says so", async () => {
    world.record = { own: "Write me a note", digest: [], unseen: false };
    const chat = turns + 1;
    const input = proseOf("docx", "The drive is 878 km, about 9 hours.");
    const first = await make(input, [], chat);
    expect(first.design).toEqual(["invented_number"]);
    expect(first.note).not.toMatch(/did not pass its design check/u);
    expect(first.note).not.toMatch(/illustrative|slide/u);
    expect(first.note).toMatch(/keep it as it is/u);
    const second = await make(input, [], chat);
    expect(second).toMatchObject({ made: true, sent: true });
    expect(second.note).toMatch(
      /not double-checked; do not repeat or contradict it/u
    );
  });

  // Both notes moved into the registry (note/made-file.figures-told, .figures-keep, .marked) word
  // for word: each is held to the text the code strings wrote before the move.
  it("word for word as the code wrote it before the registry", async () => {
    world.record = { own: "Write me a note", digest: [], unseen: false };
    const chat = turns + 1;
    const input = proseOf("docx", "The drive is 878 km, about 9 hours.");
    const first = await make(input, [], chat);
    expect(first.note).toBe(
      "Not sent yet (round 1 of 1): these figures are in nothing they said, sent or you read here.\n1. the document: 878 is in nothing they said or you read here; look it up, or take it out if you made it up.\nCorrect any you got wrong and take out any you made up. One you know is right, keep it as it is and call make_document again: the file then goes, its caption ending on a line that not all of it was double-checked."
    );
    const second = await make(input, [], chat);
    expect(second.note).toBe(
      "It has gone to them, its caption saying what is in it. Do not paste it or describe it. If their message asked a question or for a judgement, such as which is largest, what changed most or whether it is worth it, answer it now in the chat from what you worked out: the answer first, then why, with the figures that decide it, so they never have to open the file to read it. Otherwise add nothing unless you ask them something. Its caption ends with a line that some figures were not double-checked; do not repeat or contradict it."
    );
  });
});
