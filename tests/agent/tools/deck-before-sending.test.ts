/**
 * A deck and a chart before anything is sent (the acceptance run of 2026-11-26, scenarios 08 and 14;
 * decisions SXSY1-1, SXSY1-6 and SXSY1-7), through the real `make_document` on a coordinator's
 * turn, drawn and read back by the real local documents adapter. The card renderer and the decision
 * layer are fakes that record what they were handed, so no browser starts and no paid call runs;
 * what is kept and sent is recorded, never sent.
 *
 * The run's words: asked for "a clean 5-slide deck", ours sent six slides and then a second deck;
 * asked for "a chart of monthly revenue by region that I can drop into a slide", ours sent a
 * PowerPoint and no picture, so nothing could be seen without opening it. Nothing looked at a
 * slide before it went.
 */
import type * as EveTools from "eve/tools";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as Buyer from "@agent/lib/commerce/buyer";
import type * as Files from "@agent/lib/documents/files";
import type * as FileRows from "@db/services/files";
import type * as Taint from "@agent/lib/messaging/taint";
import type * as Start from "@agent/lib/orchestration/start";
import type { JsonValue } from "@core/control-plane/types";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";
import type { RenderCardRequest } from "@core/ports/browser";
import type { DecideRequest } from "@core/ports/llm";
import { lookQuestions } from "@core/design/verify";
import { seedPrompts } from "@tests/helpers/prompts";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
} from "@tests/helpers/dynamic";

// No database: a read that cannot connect fails at once (decision IC2).
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface Sent {
  readonly name: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
  readonly caption: string | undefined;
  readonly toStore: boolean;
  readonly answers: boolean;
}

interface World {
  /** What the decision layer says about the slides: clean, cut off, or no answer at all. */
  look: "clean" | "cut" | "fails";
  /** The card renderer draws, or fails. */
  draws: boolean;
  readonly cards: RenderCardRequest[];
  readonly asked: DecideRequest[];
  readonly kept: string[];
  readonly sent: Sent[];
}

// Each case makes real decks through the tool, under half a second alone; beside other rounds'
// checks on this machine a file of such cases ran 30 times slower, past the 5 s default.
vi.setConfig({ testTimeout: 30_000 });

const world = vi.hoisted((): World => ({
  look: "clean",
  draws: true,
  cards: [],
  asked: [],
  kept: [],
  sent: [],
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
  const { default: plane } = await import("@config/control-plane");
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    productionComposition: {
      // The real registry on its deployed seeds: the look's questions are worded as production's.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane, signoffs: [] }) },
    },
  };
});
vi.mock("@db/services/files", async (importOriginal) => ({
  ...(await importOriginal<typeof FileRows>()),
  conversationUserId: async () => "user-deck",
}));
vi.mock("@agent/lib/messaging/taint", async (importOriginal) => ({
  ...(await importOriginal<typeof Taint>()),
  // Nothing on record to trace figures to: the grounding lint stands aside, as it does for a worker.
  wordsOnRecord: async () => undefined,
}));
vi.mock("@agent/lib/pages/zone", () => ({
  pageZoneOf: async () => "Asia/Kolkata",
}));
vi.mock("@agent/lib/teams/kits", () => ({
  brandLookFor: async () => undefined,
}));
vi.mock("@agent/lib/orchestration/start", () => ({
  // No job of the turn's own answers here: the tool's result goes back as it is.
  withJobsAnswered: (async (_turn, _call, output) =>
    output) satisfies typeof Start.withJobsAnswered,
}));
vi.mock("@agent/lib/documents/files", async (importOriginal) => ({
  ...(await importOriginal<typeof Files>()),
  keepMadeFile: async (input: { readonly file: { readonly name: string } }) => {
    world.kept.push(input.file.name);
    return { row: { id: `made-${String(world.kept.length)}` }, url: "" };
  },
  sendMadeFile: async (input: {
    readonly file: {
      readonly name: string;
      readonly mediaType: string;
      readonly bytes: Uint8Array;
    };
    readonly caption?: string | undefined;
    readonly toStore: boolean;
    readonly answers?: unknown;
  }) => {
    world.sent.push({
      name: input.file.name,
      mediaType: input.file.mediaType,
      bytes: input.file.bytes,
      caption: input.caption,
      toStore: input.toStore,
      answers: input.answers !== undefined,
    });
    return { mode: "native" };
  },
}));
vi.mock("@agent/lib/turn-stack", () => {
  const document = createLocalDocumentsPort();
  /** A PNG's first bytes: what the look and the chat are handed is a picture. */
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  return {
    turnStack: async () => ({
      ctl: () => ({ market: "in", signal: new AbortController().signal }),
      stack: {
        document,
        browser: {
          renderCard: async (request: RenderCardRequest) => {
            world.cards.push(request);
            if (!world.draws) throw new Error("No browser here.");
            return {
              bytes: png,
              mediaType: "image/png",
              width: request.width,
              height: request.maxHeight,
            };
          },
        },
        llm: {
          decide: async (request: DecideRequest) => {
            world.asked.push(request);
            if (world.look === "fails") throw new Error("Late.");
            return {
              answers: request.questions.map((question) => ({
                id: question.id,
                value: world.look === "cut" && question.id === "cut_off",
                // The chance of yes, as Jev states it (QQ1): a sure yes, else a sure no.
                probability:
                  world.look === "cut" && question.id === "cut_off"
                    ? 0.95
                    : 0.04,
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

/** The person's own turn, in India as the run's was unless a case says another market. */
const coordinator = (turnKey: string, market: string) => ({
  current: messagingAuth({
    userId: "user-deck",
    channel: "simulator",
    conversationId: "conversation-deck",
    conversation: { channel: "simulator", conversationId: "thread-deck" },
    market,
    route: "tools",
    turnKey,
    inboundId: 1n,
    subjectHash: "abcdefabcdefabcd",
  }),
  initiator: null,
});

let turns = 0;

/** What the model hands `make_document`: plain JSON, as it comes off the wire. */
type MakeInput = Readonly<Record<string, JsonValue>>;

/** One call of `make_document`, as the model makes it, on a turn of its own. */
async function make(input: MakeInput, market = "in") {
  turns += 1;
  const context = dynamicContextFor({
    auth: coordinator(`turn-deck-${String(turns)}`, market),
  });
  const tool = dynamicTool(
    await evaluateDynamic(documents, context),
    "make_document"
  );
  const schema: unknown = tool.inputSchema;
  if (!(schema instanceof z.ZodType)) throw new Error("not a zod schema");
  return z
    .looseObject({
      made: z.boolean(),
      sent: z.boolean().optional(),
      note: z.string().optional(),
      design: z.array(z.string()).optional(),
      design_look: z.string().optional(),
      chart_picture: z.string().optional(),
    })
    .parse(
      await tool.execute(
        schema.parse(input),
        // SAFETY: the tool reads the session's auth, the call's id and the messages it was given.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields the tool reads.
        {
          ...context,
          messages: [],
          callId: `call-${String(turns)}`,
          abortSignal: new AbortController().signal,
        } as never
      )
    );
}

/** The five slides the model wrote for the run's ask (scenario 08), its first its own title slide. */
const theRunsSlides: JsonValue[] = [
  { title: "Hero Labs: revenue has tripled since seed", layout: "title" },
  {
    title: "Appointment reminders help clinics reduce no-shows",
    columns: [
      {
        heading: "The product",
        bullets: [
          "AI assistant for small clinics",
          "Handles appointment reminders",
        ],
      },
      {
        heading: "Customer outcome",
        bullets: ["Customers see no-shows down 32%"],
      },
    ],
  },
  {
    title: "Monthly recurring revenue grew 3× in 9 months",
    chart: {
      kind: "bar",
      title: "Monthly recurring revenue ($k)",
      categories: ["Seed round", "Now"],
      series: [{ name: "MRR", values: [18, 54] }],
    },
  },
  {
    title: "140 clinics pay for Hero Labs today",
    // The run's `stat`, as the tool takes a slide's figures now: one list (SXSY1-9).
    stats: [
      {
        value: "140",
        label: "paying clinics",
        note: "1.8% monthly churn · team of 9",
      },
    ],
  },
  {
    title: "Raising $3M to expand into dental chains",
    layout: "closing",
    bullets: ["Seed extension", "Next market: dental chains"],
  },
];

const theRunsDeck = {
  format: "pptx",
  title: "Hero Labs investor deck",
  slides: theRunsSlides,
  slides_asked: 5,
} satisfies MakeInput;

/**
 * Scenario 14's one slide, its chart the run's own figures (INR thousand, January to June). They
 * gave no number of slides, so the count is 0 (SXSY1-11).
 */
const byRegion = {
  format: "pptx",
  title: "H1 2026 monthly revenue by region",
  slides_asked: 0,
  slides: [
    {
      title: "West grew fastest; East barely grew",
      bullets: ["Q2 vs Q1: West +46.8%; East +2.4%."],
      chart: {
        kind: "line",
        title: "Monthly revenue by region (₹ thousands)",
        categories: ["Jan", "Feb", "Mar", "Apr", "May", "Jun"],
        series: [
          { name: "North", values: [420, 435, 410, 450, 465, 480] },
          { name: "South", values: [610, 640, 655, 700, 720, 760] },
          { name: "East", values: [280, 270, 290, 275, 300, 285] },
          { name: "West", values: [190, 210, 230, 270, 310, 345] },
        ],
      },
    },
  ],
} satisfies MakeInput;

/** Every part of a sent deck a slide draws from (slides, layouts, masters), with what each says. */
function drawnFrom(sent: Sent | undefined) {
  const parts = unzipSync(sent?.bytes ?? new Uint8Array());
  return Object.entries(parts)
    .filter(([name]) =>
      /^ppt\/(?:slides|slideLayouts|slideMasters)\/[^/]+\.xml$/u.test(name)
    )
    .map(([name, data]) => ({ name, xml: strFromU8(data) }));
}

/** A sent deck's slides, read straight out of the file. */
function slidesOf(sent: Sent | undefined) {
  const parts = unzipSync(sent?.bytes ?? new Uint8Array());
  return Object.keys(parts)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/u.test(name))
    .toSorted(
      (a, b) =>
        Number(/(\d+)\.xml$/u.exec(a)?.[1]) -
        Number(/(\d+)\.xml$/u.exec(b)?.[1])
    )
    .map((name) =>
      [
        ...strFromU8(parts[name] ?? new Uint8Array()).matchAll(
          /<a:t>([^<]*)<\/a:t>/gu
        ),
      ]
        .map((match) => match[1] ?? "")
        .join(" ")
    );
}

beforeEach(() => {
  world.look = "clean";
  world.draws = true;
  world.cards.length = 0;
  world.asked.length = 0;
  world.kept.length = 0;
  world.sent.length = 0;
});

describe("a deck counted before it goes (SXSY1-1)", () => {
  it("sends the run's deck once, as the five slides they asked for", async () => {
    // The title slide says today on their clock: the run's day, held still so the case reads the
    // same on any day it runs (it read "27 November 2026" once the 26th had passed in Kolkata).
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.parse("2026-11-26T12:00:00+05:30"),
    });
    const answer = await make(theRunsDeck).finally(() => {
      vi.useRealTimers();
    });
    expect(answer).toMatchObject({ made: true, sent: true });
    expect(world.sent.map((each) => each.name)).toEqual([
      expect.stringMatching(/\.pptx$/u),
    ]);
    const slides = slidesOf(world.sent[0]);
    expect(slides).toHaveLength(5);
    expect(slides[0]).toContain("Hero Labs: revenue has tripled since seed");
    expect(slides[0]).toContain("26 November 2026");
    // "Made by UltraAgent, an AI agent" sat on every slide's layout; India's law asks for no label.
    expect(
      drawnFrom(world.sent[0])
        .filter((part) => part.xml.includes("Made by"))
        .map((part) => part.name)
    ).toEqual([]);
  });

  it("keeps a market's own label on every slide and on the chart where its law asks for one", async () => {
    const answer = await make({ ...byRegion, chart_here: true }, "kr");
    expect(answer).toMatchObject({ made: true, sent: true });
    const deck = world.sent.find((each) => each.name.endsWith(".pptx"));
    const parts = unzipSync(deck?.bytes ?? new Uint8Array());
    // The layouts its slides sit on, each named by a slide's own relationships.
    const used = Object.entries(parts)
      .filter(([name]) =>
        /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/u.test(name)
      )
      .map(
        ([, rels]) =>
          /Target="\.\.\/slideLayouts\/(slideLayout\d+\.xml)"/u.exec(
            strFromU8(rels)
          )?.[1] ?? ""
      );
    expect(used.length).toBeGreaterThan(0);
    expect(
      drawnFrom(deck)
        .filter((part) =>
          used.some((layout) => part.name === `ppt/slideLayouts/${layout}`)
        )
        .filter((part) => !part.xml.includes("AI가 작성한 내용입니다."))
        .map((part) => part.name)
    ).toEqual([]);
    expect(
      world.cards.find((card) =>
        card.html.includes("Monthly revenue by region")
      )?.html
    ).toContain("AI가 작성한 내용입니다.");
  });

  it("keeps and sends nothing when the count read back is not the number asked, and says why", async () => {
    const six = {
      ...theRunsDeck,
      slides: [
        ...theRunsSlides,
        {
          title: "Customers see no-shows down 32%",
          bullets: ["Across 140 clinics"],
        },
      ],
    };
    const first = await make(six);
    expect(first.made).toBe(false);
    expect(first.note).toContain("it has 6 slides, and they asked for 5");
    expect(world.kept).toEqual([]);
    expect(world.sent).toEqual([]);
    // Again wrong, then the honest line: nothing sent, and no try after it.
    const second = await make(six);
    expect(second.note).toContain("they asked for 5");
    const last = await make(six);
    expect(last.made).toBe(false);
    expect(last.note).toContain("do not try again now");
    expect(last.note).toContain("not the 5 they asked for");
    expect(world.sent).toEqual([]);
    // Made right, it goes, and the rounds start afresh.
    expect((await make(theRunsDeck)).made).toBe(true);
    expect(world.sent).toHaveLength(1);
  });

  it("makes no deck whose count was left out, so ours cannot make it one too many (SXSY1-11)", async () => {
    // The run's ask, nearby: five slides in the run's own words, none of them a title slide, and
    // the count left out. Ours went ahead of them, so six went where five were asked.
    const { slides_asked: _asked, ...unsaid } = {
      ...theRunsDeck,
      slides: [
        ...theRunsSlides.slice(1, 3),
        {
          title: "140 clinics pay for Hero Labs today",
          bullets: ["1.8% monthly churn", "A team of 9"],
        },
        ...theRunsSlides.slice(4),
        {
          title: "Customers see no-shows down 32%",
          bullets: ["Across 140 clinics"],
        },
      ],
    };
    const first = await make(unsaid);
    expect(first.made).toBe(false);
    expect(first.note).toContain("give slides_asked");
    expect(world.kept).toEqual([]);
    expect(world.sent).toEqual([]);
    expect(world.cards).toEqual([]);
    // Given, the five go as five, none of ours ahead of them.
    expect(await make({ ...unsaid, slides_asked: 5 })).toMatchObject({
      made: true,
      sent: true,
    });
    const five = slidesOf(world.sent[0]);
    expect(five).toHaveLength(5);
    expect(five[0]).toContain(
      "Appointment reminders help clinics reduce no-shows"
    );
    // No number given: ours goes first, as before.
    world.sent.length = 0;
    expect(await make({ ...unsaid, slides_asked: 0 })).toMatchObject({
      made: true,
      sent: true,
    });
    const six = slidesOf(world.sent[0]);
    expect(six).toHaveLength(6);
    expect(six[0]).toContain("Hero Labs investor deck");
  });
});

/** How many of a sent deck's boxes on one slide have a fill of their own and hold one of `values`. */
async function cardsOn(
  sent: Sent | undefined,
  at: number,
  values: readonly string[]
) {
  const back = await createLocalDocumentsPort().readBack(
    { format: "pptx", bytes: sent?.bytes ?? new Uint8Array() },
    { market: "in", signal: new AbortController().signal }
  );
  const slide =
    back.layout?.format === "pptx" ? back.layout.slides[at] : undefined;
  return (slide?.boxes ?? []).filter(
    (box) =>
      box.fill !== undefined &&
      box.paragraphs.some((paragraph) => values.includes(paragraph.text))
  ).length;
}

describe("a slide's figures in one list (SXSY1-9)", () => {
  /** The run's "140 clinics" slide, its one figure given as the model now gives it. */
  const clinics = {
    title: "140 clinics pay for Hero Labs today",
    stats: [
      {
        value: "140",
        label: "paying clinics",
        note: "1.8% monthly churn · team of 9",
      },
    ],
  };
  const traction = {
    title: "Revenue has tripled since our seed round",
    stats: [
      { value: "3x", label: "revenue since seed" },
      { value: "$54k", label: "MRR" },
      { value: "140", label: "paying clinics" },
    ],
  };

  it("draws one figure alone, as a slide's single figure is drawn, and two to four side by side as cards", async () => {
    const answer = await make({
      ...theRunsDeck,
      slides_asked: 3,
      slides: [theRunsSlides[0] ?? null, clinics, traction],
    });
    expect(answer).toMatchObject({ made: true, sent: true });
    const [deck] = world.sent;
    const slides = slidesOf(deck);
    expect(slides).toHaveLength(3);
    for (const words of ["140", "paying clinics", "1.8% monthly churn"]) {
      expect(slides[1]).toContain(words);
    }
    expect(await cardsOn(deck, 1, ["140"])).toBe(0);
    expect(await cardsOn(deck, 2, ["3x", "$54k", "140"])).toBe(3);
  });

  it("names a figure that is too long where the model wrote it, and takes no more than four", async () => {
    const long = await make({
      ...theRunsDeck,
      slides_asked: 2,
      slides: [
        theRunsSlides[0] ?? null,
        {
          ...clinics,
          // 30 characters, where a slide's single figure takes 24.
          stats: [
            {
              value: "140 paying clinics, up from 40",
              label: "paying clinics",
            },
          ],
        },
      ],
    });
    expect(long.made).toBe(false);
    expect(long.note).toContain("slides.1.stats.0.value");
    await expect(
      make({
        ...theRunsDeck,
        slides_asked: 2,
        slides: [
          theRunsSlides[0] ?? null,
          { ...traction, stats: [...traction.stats, ...traction.stats] },
        ],
      })
    ).rejects.toThrow("expected array to have <=4 items");
    expect(world.sent).toEqual([]);
  });
});

/**
 * Scenario 14's question as a workbook: each region's growth worked out by a formula column, as a
 * founder's sheet has it, and its chart over `charted`. The run's own figures: West +46.8%, East
 * +2.4%. Column 4 holds words.
 */
function growth(charted: readonly number[]) {
  const columns: JsonValue[] = [
    { header: "Region" },
    { header: "Q1", kind: "number" },
    { header: "Q2", kind: "number" },
    { header: "Growth", kind: "percent", formula: "=(C{r}-B{r})/B{r}" },
    { header: "Note" },
  ];
  return {
    format: "xlsx",
    title: "Q1 to Q2 by region",
    chart_here: true,
    sheets: [
      {
        name: "Regions",
        columns,
        rows: [
          ["West", 630, 925, null, "fastest"],
          ["East", 840, 860, null, "flat"],
        ],
        chart: {
          kind: "bar",
          title: "Growth, Q2 on Q1",
          categoryColumn: 0,
          valueColumns: [...charted],
        },
      },
    ],
  } satisfies MakeInput;
}

describe("a chart's picture, drawn from the file's own chart (SXSY1-10)", () => {
  it("shows the values a formula column works out, as the file's own chart does", async () => {
    const answer = await make(growth([3]));
    expect(answer).toMatchObject({ made: true, sent: true });
    expect(world.sent.map((each) => each.name)).toEqual([
      "chart.png",
      expect.stringMatching(/\.xlsx$/u),
    ]);
    const drawn = world.cards.find((card) =>
      card.html.includes("Growth, Q2 on Q1")
    );
    // Each bar with its figure: the file's worked-out 0.468 and 0.024, where the plan held none.
    expect(drawn?.html).toContain(">0.47<");
    expect(drawn?.html).toContain(">0.02<");
    expect(answer.chart_picture).toContain("went to them as a picture");
  });

  it("sends no picture of a chart with no figure in it, and the model hears that none went", async () => {
    const answer = await make(growth([4]));
    expect(answer).toMatchObject({ made: true, sent: true });
    expect(world.sent.map((each) => each.mediaType)).toEqual([
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ]);
    expect(world.cards).toEqual([]);
    expect(answer.chart_picture).toContain(
      "No picture of a chart went to them"
    );
  });
});

describe("a deck looked at before it goes (SXSY1-6)", () => {
  it("draws its slides from the file's own read-back and asks the look once, as pictures", async () => {
    await make(theRunsDeck);
    expect(world.cards).toHaveLength(1);
    const sheet = world.cards[0]?.html ?? "";
    for (const words of [
      "Hero Labs: revenue has tripled since seed",
      "Customers see no-shows down 32%",
      "Next market: dental chains",
    ]) {
      expect(sheet).toContain(words);
    }
    // The chart box holds the spec's chart, drawn.
    expect(sheet).toContain("<svg");
    expect(world.asked).toHaveLength(1);
    expect(world.asked[0]?.family).toBe("picture");
    expect(world.asked[0]?.questions.map((question) => question.id)).toEqual(
      lookQuestions(seedPrompts).map((question) => question.id)
    );
    expect(
      world.asked[0]?.input[0]?.content.filter((part) => part.type === "image")
    ).toHaveLength(1);
  });

  it("sends a sure fault back for one redraft, then the deck goes with the fault named", async () => {
    world.look = "cut";
    const first = await make(theRunsDeck);
    expect(first.made).toBe(false);
    expect(first.design).toEqual(["overflow"]);
    expect(first.note).toContain("Nothing was sent");
    expect(first.note).toContain("round 1 of 1");
    expect(world.sent).toEqual([]);
    const second = await make(theRunsDeck);
    expect(second).toMatchObject({ made: true, sent: true });
    expect(second.design_look).toContain("A look at its slides still found");
    expect(world.sent).toHaveLength(1);
    // The next deck in the chat gets its own round again.
    world.look = "clean";
    const third = await make(theRunsDeck);
    expect(third.design_look).toBeUndefined();
  });

  it("never looks at a file that is not a deck", async () => {
    const answer = await make({
      format: "pdf",
      title: "Hero Labs one-pager",
      blocks: [
        {
          type: "paragraph",
          text: "Revenue has tripled since our seed round.",
        },
      ],
    });
    expect(answer).toMatchObject({ made: true, sent: true });
    expect(world.cards).toEqual([]);
    expect(world.asked).toEqual([]);
  });

  it("finds nothing where it cannot draw or the look does not answer: the deck goes", async () => {
    world.draws = false;
    expect(await make(theRunsDeck)).toMatchObject({ made: true, sent: true });
    expect(world.asked).toEqual([]);
    world.draws = true;
    world.look = "fails";
    expect(await make(theRunsDeck)).toMatchObject({ made: true, sent: true });
    expect(world.sent).toHaveLength(2);
  });
});

describe("a chart they asked for, as a picture in the chat (SXSY1-7)", () => {
  it("goes ahead of the file, drawn from the file's own chart, in the chat and never to their store", async () => {
    const answer = await make({ ...byRegion, chart_here: true });
    expect(answer).toMatchObject({ made: true, sent: true });
    expect(world.sent.map((each) => [each.name, each.mediaType])).toEqual([
      ["chart.png", "image/png"],
      [
        expect.stringMatching(/\.pptx$/u),
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      ],
    ]);
    const [picture, file] = world.sent;
    expect(picture?.toStore).toBe(false);
    expect(picture?.caption).toBe("Monthly revenue by region (₹ thousands)");
    // The file is the turn's answer; the picture rides ahead of it.
    expect(picture?.answers).toBe(false);
    expect(file?.answers).toBe(true);
    const drawn = world.cards.find((card) =>
      card.html.includes("Monthly revenue by region")
    );
    for (const name of ["North", "South", "East", "West", "Jun"]) {
      expect(drawn?.html).toContain(name);
    }
    // Nothing of ours on it where no law asks for a label.
    expect(drawn?.html).not.toContain("Made by");
    expect(answer.chart_picture).toContain("went to them as a picture");
  });

  it("is not sent when they did not ask, and the model hears so when the file holds no chart", async () => {
    await make(byRegion);
    expect(world.sent.map((each) => each.mediaType)).toEqual([
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ]);
    world.sent.length = 0;
    // The run's title slide and its "140 clinics" slide: a deck with no chart in it.
    const none = await make({
      ...theRunsDeck,
      slides: theRunsSlides.filter((_, at) => at === 0 || at === 3),
      slides_asked: 2,
      chart_here: true,
    });
    expect(world.sent).toHaveLength(1);
    expect(none.chart_picture).toContain("No picture of a chart went to them");
  });
});
