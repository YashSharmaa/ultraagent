/**
 * Cards are back in one message (decisions CBK3 to CBK5), on real SQL (PGlite with the tree's schema),
 * the real fan-in, result delivery and senders, to a fake channel that counts each separate message
 * a person sees (`tests/helpers/outbound-count.ts`). A job that hands back a card of options, or a
 * place's own photo, sends ONE message where one reply holds: the card with the answer as its
 * caption, the picks' links and a research answer's page as buttons under it where the channel
 * draws them, and the photos its rows show never as messages of their own. A coworking
 * comparison and a weekend trip came as words alone, the page as a second message.
 * The pictures are kept as the workers' tools keep them (made files of kind image); the judge's
 * verdict is written straight onto the job. Made-up places, prices and links only.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type * as settings from "@config/settings";
import controlPlane from "@config/control-plane";
import type { ChannelId } from "@core/control-plane/types";
import { workerKinds } from "@core/orchestration/kinds";
import type { TaskKind } from "@core/orchestration/kinds";
import type { ConversationPolicy, ConversationRef } from "@core/ports/channel";
import { noticeText } from "@core/turn/entry";
import { searchAnswerMark } from "@core/turn/lookup";
import { channelIdentities, conversations } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import { createMadeFile, unsentFilesOfTasks } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  deleteEvidenceOfEnded,
  moveTask,
  saveEvidence,
  saveTaskReport,
} from "@db/services/tasks";
import type { EvidenceItem } from "@core/orchestration/report";
import type { SettledLead } from "@core/orchestration/pick";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { messageCount } from "@tests/helpers/outbound-count";
import type { MessageCount } from "@tests/helpers/outbound-count";
import { oneReplyOffForThisTest } from "@tests/helpers/one-reply-switch";

interface State {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
  /**
   * What a research answer's main page's own picture measured as (DDD7): a photo's size and a
   * sample with many colours by default, so its preview shows; a logo where a case says so.
   */
  previewPicture?: "none" | "unread" | "photo" | "logo";
  /** The pages whose picture was measured, in order. */
  measured?: string[];
}

/** A button as the channel was asked to draw it. */
interface SentButton {
  readonly label: string;
  readonly kind?: string | undefined;
  readonly value?: string | undefined;
  readonly ownLink?: true | undefined;
}

const state = vi.hoisted((): State => ({}));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return state.database;
  },
}));
vi.mock("@config/settings", async (importOriginal) =>
  (await import("@tests/helpers/one-reply-switch")).withOneReplySwitch(
    await importOriginal<typeof settings>()
  )
);
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
// The main page's own picture as the channel would draw it, measured on our server (DDD7): a
// grid of pixels, a photo's many colours or a mark on a plain white ground.
vi.mock("@agent/lib/pages/build", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  previewPictureOf: async (...args: readonly [object, object, string]) => {
    const [, , url] = args;
    state.measured?.push(url);
    const kind = state.previewPicture ?? "photo";
    if (kind === "none" || kind === "unread") return kind;
    const side = 32;
    const rgba = new Uint8Array(side * side * 4);
    for (let at = 0; at < side * side; at += 1) {
      const x = at % side;
      const y = Math.floor(at / side);
      const n = (x * 7919 + y * 104_729) % 251;
      const mark = (x - 16) ** 2 + (y - 16) ** 2 < 64;
      rgba.set(
        kind === "photo"
          ? [
              (n * 37) % 256,
              (n * 91 + y * 5) % 256,
              (n * 53 + x * 3) % 256,
              255,
            ]
          : mark
            ? [218, 85, 47, 255]
            : [255, 255, 255, 255],
        at * 4
      );
    }
    return {
      width: 1200,
      height: 630,
      sample: { width: side, height: side, rgba },
    };
  },
}));

const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const client = new PGlite();
const database = drizzle(client);

let counted: MessageCount = messageCount();
/** Each send's buttons, by label, each file or picture that went, and each file's caption. */
let buttons: string[] = [];
/** The same buttons whole, with what each opens and whether it is marked an address of ours. */
let opened: SentButton[] = [];
let files: string[] = [];
let captions: string[] = [];
/** What was counted, as the telemetry port was handed it. */
let metrics: {
  readonly name: string;
  readonly value: number;
  readonly labels: Readonly<Record<string, string>>;
}[] = [];
/** Each words send's preview address, as the channel was asked for it (CBK12). */
let previews: (string | undefined)[] = [];
/** Albums sent, each one message. */
let albums = 0;
/** The next send is refused for a flood wait, as Telegram's 429 is, so the result is retaken. */
let floodNext = false;
const flood = () => {
  if (!floodNext) return undefined;
  return {
    mode: "blocked" as const,
    reason: "rate" as const,
    retryAfter: new Date(Date.now() + 1000).toISOString(),
  };
};
/** Whether the channel draws a link's button itself (Telegram) or not (iMessage). */
let urlButtons = true;
/** Whether a previewed link goes as a message of its own, as Linq's iMessage sends it (CBK17). */
let previewOwnMessage = false;
/** What the composer writes, or nothing for a composer that does not answer. */
let composed: string | undefined;
/** The decision layer's chance that the findings past the words were asked for; none: no answer. */
let askedChance: number | undefined;

const policies: Record<"telegram" | "imessage", ConversationPolicy> = {
  telegram: {
    canSendFreeform: true,
    canInitiate: "yes",
    budget: { minGapMs: 1000 },
  },
  imessage: {
    canSendFreeform: true,
    canInitiate: "no",
    budget: { minGapMs: 800, consecutiveOutboundLeft: 4 },
  },
};
let policy: ConversationPolicy = policies.telegram;

const channel = {
  policy: async () => policy,
  capabilities: async () => ({
    thumbnail: "none",
    buttons: {
      url: urlButtons ? "native" : "none",
      app: "none",
      copy: urlButtons ? "native" : "none",
      callback: urlButtons ? "native" : "none",
    },
    media: { image: { out: "native", in: "native" } },
    linkPreview: previewOwnMessage ? "own_message" : undefined,
  }),
  acknowledge: async () => ({ mode: "native" as const }),
  showWorking: async () => ({ mode: "native" as const }),
  stopWorking: async () => ({ mode: "native" as const }),
  say: async (
    _conversation: ConversationRef,
    bubbles: readonly { readonly text: string }[],
    options: {
      readonly idempotencyKey: string;
      readonly linkPreview?: string | undefined;
      readonly buttons?: readonly (readonly SentButton[])[] | undefined;
    }
  ) => {
    const refused = flood();
    if (refused) return bubbles.map(() => refused);
    previews.push(options.linkPreview);
    counted.bubbles(bubbles.map(({ text }) => text));
    buttons.push(...(options.buttons ?? []).flat().map(({ label }) => label));
    opened.push(...(options.buttons ?? []).flat());
    return bubbles.map((_, index) => ({
      mode: "native" as const,
      id: `${options.idempotencyKey}:${String(index)}`,
    }));
  },
  askChoice: async (_conversation: ConversationRef, prompt: string) => {
    counted.one("ask", prompt);
    return { mode: "native" as const, id: "ask" };
  },
  sendFile: async (
    _conversation: ConversationRef,
    file: { readonly name: string },
    options: {
      readonly caption?: string | undefined;
      readonly links?: readonly { readonly label: string }[] | undefined;
      readonly buttons?: readonly (readonly SentButton[])[] | undefined;
    }
  ) => {
    const refused = flood();
    if (refused) return refused;
    counted.one("file", options.caption ?? "");
    files.push(file.name);
    captions.push(options.caption ?? "");
    buttons.push(
      ...(options.links ?? []).map(({ label }) => label),
      ...(options.buttons ?? []).flat().map(({ label }) => label)
    );
    opened.push(...(options.buttons ?? []).flat());
    return { mode: "native" as const, id: file.name };
  },
  sendAlbum: async (
    _conversation: ConversationRef,
    album: readonly { readonly name: string }[],
    options: { readonly caption?: string | undefined }
  ) => {
    const refused = flood();
    if (refused) return refused;
    // One message to the person: an album under one caption.
    counted.one("file", options.caption ?? "");
    albums += 1;
    files.push(...album.map(({ name }) => name));
    captions.push(options.caption ?? "");
    return { mode: "native" as const, id: "album" };
  },
  handoff: async (
    _conversation: ConversationRef,
    _purpose: string,
    url: string
  ) => {
    counted.one("link", url);
    return { mode: "native" as const, id: url };
  },
};

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  state.composition = {
    source: { effective: async () => ({ plane: controlPlane }) },
    stackFor: () => ({
      channel,
      blob: { get: async () => new Uint8Array([1, 2, 3]) },
      connectorFor: () => ({ unaskable: async () => [] }),
      llm: {
        complete: async () => {
          if (composed === undefined) throw new Error("No composer here.");
          return { text: composed };
        },
        decide: async (request: {
          readonly questions: readonly { readonly id: string }[];
        }) => {
          if (askedChance === undefined) throw new Error("Late.");
          return {
            answers: request.questions.map(({ id }) => ({
              id,
              value: askedChance !== undefined && askedChance >= 0.5,
              probability: askedChance,
            })),
          };
        },
      },
    }),
    ledger: { require: async () => undefined, record: async () => undefined },
    meter: { flush: async () => undefined },
    telemetry: {
      metric: (
        name: string,
        value: number,
        labels: Readonly<Record<string, string>>
      ) => {
        metrics.push({ name, value, labels });
      },
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  };
}, 120_000);

afterAll(async () => {
  await client.close();
});

beforeEach(() => {
  counted = messageCount();
  buttons = [];
  opened = [];
  files = [];
  captions = [];
  previews = [];
  metrics = [];
  albums = 0;
  floodNext = false;
  urlButtons = true;
  previewOwnMessage = false;
  composed = undefined;
  askedChance = undefined;
  policy = policies.telegram;
  state.previewPicture = "photo";
  state.measured = [];
});

let people = 0;

async function aPerson(on: ChannelId = "telegram") {
  people += 1;
  const externalId = `vc-cards-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: on,
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({
      disclosedAt: new Date(Date.now() - 60 * 60_000),
      ageStatus: "adult",
      ageMethod: "self_declare",
    })
    .where(eq(channelIdentities.userId, identity.userId));
  const conversationId = await ensureConversation(database, {
    channel: on,
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "us",
  });
  return { userId: identity.userId, conversationId, channel: on };
}

type Person = Awaited<ReturnType<typeof aPerson>>;

interface Picks {
  readonly heading: string;
  /** `pictured`: the card's row draws this option's own page photo, as the card records it (CBK9). */
  readonly picks: readonly {
    readonly title: string;
    readonly url: string;
    readonly pictured?: boolean;
  }[];
}

/** What a job made, as its tools keep it: a card of options, an own photo, a page. */
type Made =
  | { readonly as: "card"; readonly options: Picks }
  | {
      readonly as: "photo";
      readonly title: string;
      readonly url: string;
      /** Its button's words, as `deliverPicture` keeps them ("Open on <site>"); its title where left out. */
      readonly open?: string;
    }
  | { readonly as: "page"; readonly title: string }
  /** What a site showed the browser instead of its page (SXS2-P3b-3). */
  | { readonly as: "refusal"; readonly title: string; readonly url: string };

async function keep(who: Person, taskId: string, made: Made, at: number) {
  const id = randomUUID();
  const base = {
    id,
    conversationId: who.conversationId,
    userId: who.userId,
    market: "us",
    taskId,
    bytes: 3,
    blobKey: `made/${id}`,
    expiresAt: new Date(at + 86_400_000),
  };
  const row: Parameters<typeof createMadeFile>[1] =
    made.as === "card"
      ? {
          ...base,
          kind: "image",
          format: "png",
          name: "options.png",
          mediaType: "image/png",
          title: [
            made.options.heading,
            ...made.options.picks.map(
              ({ title, url }, index) =>
                `${String(index + 1)}. ${title}\n${url}`
            ),
          ].join("\n"),
          page: {
            checkedAt: at,
            sources: made.options.picks.map(({ title, url, pictured }) => ({
              title,
              url,
              pictured,
            })),
          },
        }
      : made.as === "photo" || made.as === "refusal"
        ? {
            ...base,
            kind: "image",
            format: "png",
            name: made.as === "photo" ? "photo.png" : "refused.png",
            mediaType: "image/png",
            title: made.title,
            page: {
              checkedAt: at,
              sources: [
                {
                  title:
                    made.as === "photo"
                      ? (made.open ?? made.title)
                      : made.title,
                  url: made.url,
                },
              ],
            },
          }
        : {
            ...base,
            kind: "page",
            format: "pdf",
            name: "page.json",
            mediaType: "application/pdf",
            title: made.title,
          };
  await createMadeFile(database, row);
}

/** A finished job whose findings stood, with what its tools made. */
async function finishedJob(
  who: Person,
  input: {
    readonly kind: TaskKind;
    readonly label: string;
    readonly request: string;
    readonly claims: readonly string[];
    /** Claims with the evidence each rests on, before the plain ones. */
    readonly cited?: readonly {
      readonly text: string;
      readonly evidence: readonly string[];
    }[];
    readonly made: readonly Made[];
    /** What its tools read, as they wrote it down. */
    readonly evidence?: readonly EvidenceItem[];
    /** Its settled pick, as the judge kept it. */
    readonly lead?: SettledLead;
    /** The worker's own pick, resting on the claims at these places (the cited ones first). */
    readonly pick?: { readonly choice: string; readonly restsOn: number[] };
    /** Its comparison's rows, each the option's name and one more cell, stated by a claim. */
    readonly compared?: readonly {
      readonly cells: readonly [string, string];
      readonly claim: number;
    }[];
    /** The judge kept none of its claims and hedged none: nothing it found stood (SC12). */
    readonly unbacked?: true;
  }
) {
  const id = randomUUID();
  const spec = workerKinds[input.kind];
  const at = Date.now();
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId: who.conversationId,
    userId: who.userId,
    market: "us",
    channel: who.channel,
    subjectHash: "h",
    originTurnKey: `turn-${id}`,
    kind: input.kind,
    label: input.label,
    request: input.request,
    assignment: input.request,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(at + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
    createdAt: new Date(at - 60_000),
  });
  await moveTask(database, { taskId: id, to: "running", now: at });
  /* oxlint-disable eslint/no-await-in-loop -- In the order the tools made them. */
  for (const made of input.made) await keep(who, id, made, at);
  /* oxlint-enable eslint/no-await-in-loop */
  if (input.evidence !== undefined) {
    await saveEvidence(database, { taskId: id, items: input.evidence });
  }
  const claims = [
    ...(input.cited ?? []).map(({ text, evidence }) => ({
      text,
      evidence: [...evidence],
    })),
    ...input.claims.map((text) => ({ text, evidence: [] })),
  ];
  const report: Parameters<typeof saveTaskReport>[1]["report"] = {
    claims,
    could_not_check: [],
  };
  if (input.pick !== undefined) {
    report.pick = {
      choice: input.pick.choice,
      reason: "It fits best.",
      rests_on: input.pick.restsOn,
    };
  }
  if (input.compared !== undefined) {
    report.compared = {
      columns: ["Option", "Detail"],
      rows: input.compared.map(({ cells, claim }) => ({
        cells: [...cells],
        claim,
      })),
    };
  }
  await saveTaskReport(database, { taskId: id, report });
  await moveTask(database, { taskId: id, to: "judging", now: at });
  await moveTask(database, {
    taskId: id,
    to: "done",
    now: at,
    verdict: "pass",
    judged: {
      kept: input.unbacked === true ? [] : claims,
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [],
      honest: false,
      lead: input.lead,
    },
  });
  return id;
}

const coworking: Picks = {
  heading: "Coworking day passes under ₹800",
  picks: [
    {
      title: "Bluegrid Commons",
      url: "https://bluegrid.example/day-pass",
      pictured: true,
    },
    { title: "Kiln House Desks", url: "https://kilnhouse.example/passes" },
    { title: "Harbour Loft", url: "https://harbourloft.example/day" },
  ],
};

const goaStays: Picks = {
  heading: "Goa stays for two, one weekend",
  picks: [
    { title: "Casa Palmeira", url: "https://casapalmeira.example/rooms" },
    { title: "Sal Mar Cottages", url: "https://salmar.example/stay" },
  ],
};

describe("a card of options and the answer are one message (CBK3)", () => {
  it("coworking on Telegram: the card carries the words, its picks and its page as buttons, the photo on its row", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "Coworking day passes",
      request:
        "find 3 coworking spaces near me with day passes under ₹800 and compare them",
      claims: [
        "Bluegrid Commons sells a day pass for ₹650.",
        "Kiln House Desks sells a day pass for ₹720.",
      ],
      made: [
        { as: "card", options: coworking },
        {
          as: "photo",
          title: "Bluegrid Commons",
          url: "https://bluegrid.example/day-pass",
        },
        { as: "page", title: "Coworking day passes" },
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.as).toBe("file");
    expect(files).toEqual(["options.png"]);
    expect(captions[0]).toContain(
      "Bluegrid Commons sells a day pass for ₹650."
    );
    expect(buttons).toEqual(
      expect.arrayContaining([
        "Bluegrid Commons",
        "Kiln House Desks",
        "Coworking day passes",
      ])
    );
    // The photo is on the card's row and the page is its button: nothing of the job is left.
    await expect(unsentFilesOfTasks(database, [id])).resolves.toEqual([]);
  });

  it("a weekend in Goa, asked in Hindi: one message, the stays' card first, the page a button on it", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "गोवा में एक सप्ताहांत",
      request: "दो लोगों के लिए 20 हज़ार में गोवा का एक सप्ताहांत प्लान करो",
      claims: [
        "Casa Palmeira में दो लोगों का कमरा ₹4,200 प्रति रात है।",
        "Sal Mar Cottages में कमरा ₹3,600 प्रति रात है।",
      ],
      made: [
        { as: "card", options: goaStays },
        { as: "page", title: "गोवा में एक सप्ताहांत" },
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files).toEqual(["options.png"]);
    expect(captions[0]).toContain("₹4,200");
    expect(buttons).toContain("गोवा में एक सप्ताहांत");
    await expect(unsentFilesOfTasks(database, [id])).resolves.toEqual([]);
  });

  it("restaurants from a browser job, in Spanish: one message, the card with the words, no photo after it", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "browser",
      label: "Cenar en Malasaña",
      request: "busca 3 restaurantes para cenar en Malasaña y compáralos",
      claims: [
        "Casa Ombú tiene un menú del día por 18 €.",
        "La Tasca Verde tiene un menú del día por 15 €.",
      ],
      made: [
        {
          as: "card",
          options: {
            heading: "Cenar en Malasaña",
            picks: [
              {
                title: "Casa Ombú",
                url: "https://casaombu.example/menu",
                pictured: true,
              },
              { title: "La Tasca Verde", url: "https://tascaverde.example" },
            ],
          },
        },
        {
          as: "photo",
          title: "Casa Ombú",
          url: "https://casaombu.example/menu",
        },
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files).toEqual(["options.png"]);
    expect(captions[0]).toContain("15 €");
    await expect(unsentFilesOfTasks(database, [id])).resolves.toEqual([]);
  });

  it("laptops from a shopping job: the card carries the words, the store's photo is on its row", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "shopping",
      label: "Laptops under $900",
      request: "compare 3 laptops under $900 for coding",
      claims: [
        "The Fernline 14 is $849 at Northstore.",
        "The Corvid Air 13 is $799 at Bramble Tech.",
      ],
      made: [
        {
          as: "card",
          options: {
            heading: "Laptops under $900",
            picks: [
              {
                title: "Fernline 14",
                url: "https://northstore.example/fern14",
                pictured: true,
              },
              { title: "Corvid Air 13", url: "https://bramble.example/air13" },
            ],
          },
        },
        {
          as: "photo",
          title: "Fernline 14",
          url: "https://northstore.example/fern14",
        },
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files).toEqual(["options.png"]);
    await expect(unsentFilesOfTasks(database, [id])).resolves.toEqual([]);
  });

  it("hotels on iMessage, which draws no buttons: one message, the page's link in the words under the card", async () => {
    policy = policies.imessage;
    urlButtons = false;
    const who = await aPerson("imessage");
    const id = await finishedJob(who, {
      kind: "research",
      label: "Hotels in Porto",
      request: "recommend 2 hotels in Porto for a weekend",
      claims: [
        "Hotel Ribeira Azul is €140 a night.",
        "Casa do Largo is €118 a night.",
      ],
      made: [
        {
          as: "card",
          options: {
            heading: "Hotels in Porto",
            picks: [
              { title: "Hotel Ribeira Azul", url: "https://ribeira.example" },
              { title: "Casa do Largo", url: "https://largo.example/rooms" },
            ],
          },
        },
        { as: "page", title: "Hotels in Porto" },
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files).toEqual(["options.png"]);
    expect(buttons).toEqual([]);
    expect(captions[0]).toContain("€118");
    expect(captions[0]).toMatch(/https:\/\/\S+\/files\/\S+/u);
  });

  it("a place's own photo and no card: the photo carries the words, one message", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "A quiet cafe to work from",
      request: "suggest a quiet cafe to work from near me",
      claims: ["Juniper Beans opens at 7 and has power at every table."],
      made: [
        {
          as: "photo",
          title: "Juniper Beans",
          url: "https://juniperbeans.example",
        },
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files).toEqual(["photo.png"]);
    expect(captions[0]).toContain("Juniper Beans opens at 7");
  });

  it("a research page and no picture: the page rides on the words as a button, never a second message", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "Weekend in Goa",
      request: "plan a weekend in Goa for 2 people, budget 20k",
      claims: ["A Saturday in North Goa can start at Baga beach at 8."],
      made: [{ as: "page", title: "Weekend in Goa" }],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.as).toBe("text");
    expect(buttons).toContain("Weekend in Goa");
    expect(files).toEqual([]);
  });

  it("where one reply is off, the card and the photo go as before, ahead of the words", async () => {
    oneReplyOffForThisTest();
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "Coworking day passes",
      request: "compare coworking day passes near me",
      claims: ["Bluegrid Commons sells a day pass for ₹650."],
      made: [
        { as: "card", options: coworking },
        {
          as: "photo",
          title: "Bluegrid Commons",
          url: "https://bluegrid.example/day-pass",
        },
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(files).toEqual(["options.png", "photo.png"]);
    expect(counted.arrived.at(-1)?.as).not.toBe("file");
    expect(counted.arrived.length).toBeGreaterThan(2);
  });
});

/** A claim of about 250 characters about one option, so six of them pass a caption's 1,000. */
const longClaim = (name: string, price: string) =>
  `${name} sells a day pass for ${price}, opens at eight in the morning and closes at ten at night, has fast fibre internet, a quiet room for calls, filter coffee all day, lockers you can keep overnight, and a terrace that looks over the river at sunset.`;

const sixLong = [
  longClaim("Bluegrid Commons", "₹650"),
  longClaim("Kiln House Desks", "₹720"),
  longClaim("Harbour Loft", "₹590"),
  longClaim("Palm Row Studio", "₹610"),
  longClaim("Tidewater Desks", "₹700"),
  longClaim("Laterite Works", "₹680"),
];

describe("a long answer with a card is still one message (CBK8)", () => {
  it("a 1,500-character research answer: the card carries its lead, the rest on the page's button", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "Coworking day passes",
      request: "compare 6 coworking spaces in Panjim with day passes",
      claims: sixLong,
      made: [
        { as: "card", options: coworking },
        { as: "page", title: "Coworking day passes" },
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(sixLong.join("\n\n").length).toBeGreaterThan(1500);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files).toEqual(["options.png"]);
    expect(captions[0]?.length).toBeLessThanOrEqual(1000);
    expect(captions[0]).toContain("Bluegrid Commons sells a day pass");
    expect(captions[0]).toContain(controlPlane.copy.tasks.restOnPage);
    expect(buttons).toContain("Coworking day passes");
  });

  it("a long browser answer with no page: the card carries it shortened by code, one message", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "browser",
      label: "Coworking day passes",
      request: "compare 6 coworking spaces in Panjim with day passes",
      claims: sixLong,
      made: [{ as: "card", options: coworking }],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files).toEqual(["options.png"]);
    expect(captions[0]?.length).toBeLessThanOrEqual(1000);
    expect(captions[0]).toContain("Bluegrid Commons sells a day pass");
    expect(captions[0]).not.toContain(controlPlane.copy.tasks.restOnPage);
  });
});

/** Fares a flight job's own search listed, kept by `report_options` as its card's options (W20). */
const fares: EvidenceItem = {
  id: "efares",
  kind: "options",
  source: "report_options",
  url: "https://fares.example/del-syd",
  text: JSON.stringify({
    heading: "DEL to SYD, Fridays",
    vertical: "flight",
    offers: [
      {
        id: "1",
        title: "Skyline Air, 1 stop",
        supplier: "Skyline Air",
        price: { amountMinor: 3_870_600, currency: "INR" },
        stops: 1,
        link: "https://fares.example/del-syd/fri-18-dec",
      },
      {
        id: "2",
        title: "Harbour Jet, 1 stop",
        supplier: "Harbour Jet",
        price: { amountMinor: 4_120_000, currency: "INR" },
        stops: 1,
        link: "https://fares.example/del-syd/fri-11-dec",
      },
    ],
  }),
};

/** The card those fares were drawn as, each row its fare's own page. */
const fareCard: Picks = {
  heading: "DEL to SYD, Fridays",
  picks: [
    {
      title: "Skyline Air, 1 stop",
      url: "https://fares.example/del-syd/fri-18-dec",
    },
    {
      title: "Harbour Jet, 1 stop",
      url: "https://fares.example/del-syd/fri-11-dec",
    },
  ],
};

/** A fare said at length, about 300 characters, so six of them pass a caption's 1,000. */
const longFare = (airline: string, price: string, day: string) =>
  `${airline} flies Delhi to Sydney on ${day} with one stop in Singapore for ${price}, leaving at nine in the evening and landing the next afternoon, with a checked bag of thirty kilos, a seat chosen free, meals on both legs, and a change allowed up to a day before for the fee the airline shows at checkout.`;

const sixFares = [
  longFare("Skyline Air", "₹38,706", "Friday 18 December"),
  longFare("Harbour Jet", "₹41,200", "Friday 11 December"),
  longFare("Coral Wings", "₹42,950", "Friday 4 December"),
  longFare("Monsoon Air", "₹43,300", "Friday 25 December"),
  longFare("Peregrine", "₹44,100", "Friday 1 January"),
  longFare("Kestrel Air", "₹44,800", "Friday 8 January"),
];

/** A finished flight job whose card carries its long answer. */
async function flightJob(who: Person) {
  return finishedJob(who, {
    kind: "flight",
    label: "Delhi to Sydney flight",
    request:
      "Find a Delhi to Sydney flight on a Friday, at most one stop, under ₹45,000.",
    claims: sixFares,
    made: [{ as: "card", options: fareCard }],
    evidence: [fares],
  });
}

/** The fare's own page, as the words' button: the site's address, never marked ours. */
const fareButtons = () =>
  opened.filter(
    (button) => button.value === "https://fares.example/del-syd/fri-18-dec"
  );

describe("a flight's fare on its card is its site's page, never ours (SXS2-P3-7)", () => {
  it("a long flight answer cut to its card says nothing of a page, and the fare's button is not marked ours", async () => {
    const who = await aPerson();
    const id = await flightJob(who);
    counted.from("ask");
    await deliverIfFinished(id);
    expect(sixFares.join("\n\n").length).toBeGreaterThan(1500);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files).toEqual(["options.png"]);
    const [caption = ""] = captions;
    expect(caption.length).toBeLessThanOrEqual(1000);
    expect(caption.split("\n")[0]).toBe(
      "Number 1 on the card is Skyline Air, 1 stop at ₹38,706, from fares.example."
    );
    // Cut to fit its card, and none of the answer is on the fare's site: no line says it is.
    expect(caption).not.toContain(controlPlane.copy.tasks.restOnPage);
    // Its own button under the words, the site's address, with no preview card of ours (WV5).
    expect(fareButtons()).toContainEqual(
      expect.objectContaining({ kind: "url", label: "Open on fares.example" })
    );
    expect(fareButtons().every((button) => button.ownLink === undefined)).toBe(
      true
    );
  });

  it("a retake of it is the same: no line of a page over the fare's button, which is not marked ours", async () => {
    const who = await aPerson();
    const id = await flightJob(who);
    floodNext = true;
    await deliverIfFinished(id);
    expect(counted.arrived).toEqual([]);
    floodNext = false;
    // The sweep comes back once its next try is due, with the buttons the first try kept (RW1).
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * 60_000 });
    try {
      counted.from("ask");
      await deliverIfFinished(id);
    } finally {
      vi.useRealTimers();
    }
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files).toEqual(["options.png"]);
    expect(captions[0]).not.toContain(controlPlane.copy.tasks.restOnPage);
    expect(fareButtons().length).toBeGreaterThan(0);
    expect(fareButtons().every((button) => button.ownLink === undefined)).toBe(
      true
    );
  });
});

describe("a picture stands only for what it shows (CBK11)", () => {
  it("two photos and no card: one album with the words under it, both sent", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "Two cafes to work from",
      request: "suggest two quiet cafes to work from near me",
      claims: [
        "Juniper Beans opens at 7 and has power at every table.",
        "Copper Kettle opens at 8 and has a quiet back room.",
      ],
      made: [
        {
          as: "photo",
          title: "Juniper Beans",
          url: "https://juniperbeans.example",
        },
        {
          as: "photo",
          title: "Copper Kettle",
          url: "https://copperkettle.example",
        },
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(albums).toBe(1);
    expect(files).toEqual(["photo.png", "photo.png"]);
    expect(captions[0]).toContain("Juniper Beans opens at 7");
    await expect(unsentFilesOfTasks(database, [id])).resolves.toEqual([]);
  });

  it("a card and a photo its rows do not draw: one message, the photo kept and never marked sent", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "Coworking day passes",
      request: "compare coworking day passes near me",
      claims: [
        "Bluegrid Commons sells a day pass for ₹650.",
        "Kiln House Desks sells a day pass for ₹720.",
      ],
      made: [
        { as: "card", options: coworking },
        // Kiln House's row is a badge on the card: its own photo is not on it.
        {
          as: "photo",
          title: "Kiln House Desks",
          url: "https://kilnhouse.example/passes",
        },
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files).toEqual(["options.png"]);
    const left = await unsentFilesOfTasks(database, [id]);
    expect(left.map(({ name }) => name)).toEqual(["photo.png"]);
  });
});

describe("the card under a pick is the pick's (PCM1)", () => {
  // A hotel ask: two hotels by link, "Pick one". The words picked the
  // Tidewell; the one photo kept was the Kai's, and it carried them with its own title and button.
  const kai = "https://www.kaihotels.example/en-in/hotels/kai-lumiera-goa";
  const tidewell = "https://www.tidewell.example/hotels/gtw/overview/";
  const goaPick = (pictured: readonly Made[]) => ({
    kind: "browser" as const,
    label: "Goa hotel for two",
    request: `Which of these should I book for two nights in early March, two adults? ${tidewell} or ${kai} Pick one.`,
    cited: [
      {
        text: "Kai Lumiera Resort & Spa lists an outdoor pool and a 9-hole golf course.",
        evidence: ["e-kai"],
      },
      {
        text: "Goa Tidewell Resort & Spa is on the Miramar waterfront, near Panaji.",
        evidence: ["e-tide"],
      },
    ],
    claims: [],
    evidence: [
      {
        id: "e-kai",
        kind: "page" as const,
        source: "browser_snapshot",
        url: kai,
        text: "Kai Lumiera Resort & Spa, Goa",
      },
      {
        id: "e-tide",
        kind: "page" as const,
        source: "web_fetch",
        url: tidewell,
        text: "Goa Tidewell Resort & Spa",
      },
    ],
    pick: { choice: "Goa Tidewell Resort & Spa", restsOn: [1] },
    lead: {
      pick: {
        choice: "Goa Tidewell Resort & Spa",
        reason:
          "Goa Tidewell Resort & Spa is on the Miramar waterfront, near Panaji.",
        facts: [
          "Goa Tidewell Resort & Spa is on the Miramar waterfront, near Panaji.",
        ],
        doubts: [],
      },
    },
    made: pictured,
  });
  const kaiPhoto: Made = {
    as: "photo",
    title: "Kai Lumiera Resort & Spa, Goa",
    url: kai,
    open: "Open on kaihotels.example",
  };
  const tidewellPhoto: Made = {
    as: "photo",
    title: "Goa Tidewell Resort & Spa",
    url: tidewell,
    open: "Open on tidewell.example",
  };

  it("the other option's photo alone: the answer goes with no card, and that photo is held", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, goaPick([kaiPhoto]));
    counted.from("ask");
    await deliverIfFinished(id);
    expect(files).toEqual([]);
    expect(buttons).not.toContain("Open on kaihotels.example");
    expect(captions.join("\n")).not.toContain("Kai Lumiera Resort & Spa, Goa");
    const left = await unsentFilesOfTasks(database, [id]);
    expect(left.map(({ title }) => title)).toEqual([
      "Kai Lumiera Resort & Spa, Goa",
    ]);
    // One photo held, counted once, however many times the delivery read what is still to go
    // (PCM15, the connections check of 2026-12-02: about six a reply).
    expect(
      metrics
        .filter(
          ({ name, labels }) => name === "cards.sent" && labels.kind === "photo"
        )
        .map(({ value, labels }) => [labels.outcome, value])
    ).toEqual([["off_pick", 1]]);
  });

  it("both photos, the pick the first link given: its photo, title and button carry the words, the other's held", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, goaPick([kaiPhoto, tidewellPhoto]));
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files).toEqual(["photo.png"]);
    // The words may name the other option in a fact of their own; the picture and its button are
    // the pick's, and the other's photo is the one still kept.
    expect(captions[0]).toContain("My pick: Goa Tidewell Resort & Spa");
    expect(buttons).toContain("Open on tidewell.example");
    expect(buttons).not.toContain("Open on kaihotels.example");
    const left = await unsentFilesOfTasks(database, [id]);
    expect(left.map(({ title }) => title)).toEqual([
      "Kai Lumiera Resort & Spa, Goa",
    ]);
  });

  it("two products, the pick the second link given: the pick's photo carries the words", async () => {
    const who = await aPerson();
    const first = "https://bags.example/p/cabin-lite";
    const second = "https://bags.example/p/cabin-pro";
    const id = await finishedJob(who, {
      kind: "shopping",
      label: "A cabin bag",
      request: `${first} or ${second}: which should I get?`,
      cited: [
        { text: "The Cabin Lite weighs 2.4 kg.", evidence: ["e-1"] },
        { text: "The Cabin Pro has a lifetime warranty.", evidence: ["e-2"] },
      ],
      claims: [],
      evidence: [
        {
          id: "e-1",
          kind: "page",
          source: "web_fetch",
          url: first,
          text: "The Cabin Lite",
        },
        {
          id: "e-2",
          kind: "page",
          source: "web_fetch",
          url: second,
          text: "The Cabin Pro",
        },
      ],
      pick: { choice: "Cabin Pro", restsOn: [1] },
      lead: {
        pick: {
          choice: "Cabin Pro",
          facts: ["The Cabin Pro has a lifetime warranty."],
          doubts: [],
        },
      },
      made: [
        {
          as: "photo",
          title: "The Cabin Lite",
          url: first,
          open: "Open on bags.example (Lite)",
        },
        {
          as: "photo",
          title: "The Cabin Pro",
          url: second,
          open: "Open on bags.example (Pro)",
        },
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(files).toEqual(["photo.png"]);
    expect(buttons).toContain("Open on bags.example (Pro)");
    expect(buttons).not.toContain("Open on bags.example (Lite)");
    const left = await unsentFilesOfTasks(database, [id]);
    expect(left.map(({ title }) => title)).toEqual(["The Cabin Lite"]);
  });

  it("a choice whose pick did not settle: no photo goes, neither option's (cold check)", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      ...goaPick([kaiPhoto, tidewellPhoto]),
      lead: { pick: "unsettled" },
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(files).toEqual([]);
    expect(buttons).not.toContain("Open on kaihotels.example");
    expect(buttons).not.toContain("Open on tidewell.example");
    const left = await unsentFilesOfTasks(database, [id]);
    expect(left.map(({ title }) => title).toSorted()).toEqual([
      "Goa Tidewell Resort & Spa",
      "Kai Lumiera Resort & Spa, Goa",
    ]);
  });

  // The connections check of 2026-12-02 (PCM12): the pick written shorter than its own row.
  it("the pick written shorter than its compared row: its own photo still carries the words", async () => {
    const who = await aPerson();
    const job = goaPick([kaiPhoto, tidewellPhoto]);
    const id = await finishedJob(who, {
      ...job,
      pick: { choice: "Goa Tidewell", restsOn: [1] },
      compared: [
        { cells: ["Kai Lumiera Resort & Spa", "Benaulim"], claim: 0 },
        { cells: ["Goa Tidewell Resort & Spa", "Panaji"], claim: 1 },
      ],
      lead: {
        pick: {
          choice: "Goa Tidewell",
          facts: [
            "Goa Tidewell Resort & Spa is on the Miramar waterfront, near Panaji.",
          ],
          doubts: [],
        },
      },
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(files).toEqual(["photo.png"]);
    expect(buttons).toContain("Open on tidewell.example");
    expect(buttons).not.toContain("Open on kaihotels.example");
  });

  // The connections check of 2026-12-02 (PCM13): the held photo left the words with no carrier,
  // and the preview fell back to the first listed link the words showed, the Kai's.
  it("the other option's photo held: no preview of the other option's page under the pick, by any fallback", async () => {
    const who = await aPerson();
    const job = goaPick([kaiPhoto]);
    const tidewellRead = "https://www.tidewell.example/hotels/gtw/dining/";
    const id = await finishedJob(who, {
      ...job,
      cited: [
        {
          text: `Kai Lumiera Resort & Spa lists an outdoor pool and a 9-hole golf course: ${kai}`,
          evidence: ["e-kai"],
        },
        {
          text: "Goa Tidewell Resort & Spa is on the Miramar waterfront, near Panaji.",
          evidence: ["e-tide"],
        },
      ],
      evidence: [
        searched("s-1", [kai, tidewell]),
        read("e-kai", kai, "Kai Lumiera Resort & Spa, Goa"),
        // The Tidewell's facts were read at a page no search listed: no main topic of its own.
        read("e-tide", tidewellRead, "Goa Tidewell Resort & Spa"),
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(files).toEqual([]);
    expect(previews).not.toContain(kai);
    expect(previews.filter((preview) => preview !== undefined)).toEqual([]);
  });

  // The connections check of 2026-12-02 (PCM14): what still goes was counted from the raw files.
  it("a choice nothing backed: a held photo is no picture that follows, and what the site showed goes", async () => {
    const who = await aPerson();
    const refused: Made = {
      as: "refusal",
      title: "What tidewell.example showed",
      url: tidewell,
    };
    const id = await finishedJob(who, {
      ...goaPick([kaiPhoto, refused]),
      lead: undefined,
      unbacked: true,
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(files).toEqual(["refused.png"]);
    expect(counted.arrived.map(({ words }) => words).join("\n")).not.toContain(
      "here's what I'd found only as each page showed it"
    );
    const left = await unsentFilesOfTasks(database, [id]);
    expect(left.map(({ title }) => title)).toEqual([
      "Kai Lumiera Resort & Spa, Goa",
    ]);
  });

  // The connections check's open question: a result tried again after the hour's evidence purge
  // (sweep, `deleteEvidenceOfEnded`) reads no page under the pick. The pick's own photo is then
  // held, as one that cannot be tied: the answer still goes, with no card, never an unfiltered one.
  it("a result tried after its evidence was purged: the answer goes, with no card rather than an untied one", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, goaPick([kaiPhoto, tidewellPhoto]));
    await deleteEvidenceOfEnded(database, new Date(Date.now() + 60_000));
    counted.from("ask");
    await deliverIfFinished(id);
    expect(files).toEqual([]);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived.map(({ words }) => words).join("\n")).toContain(
      "Goa Tidewell Resort & Spa"
    );
  });

  it("no pick named: the photos go as before", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "A quiet cafe",
      request: "a quiet cafe to work from near me",
      claims: ["Juniper Beans opens at 7."],
      made: [
        {
          as: "photo",
          title: "Juniper Beans",
          url: "https://juniperbeans.example",
        },
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(files).toEqual(["photo.png"]);
  });
});

describe("a retake is carried by its card too (CBK13)", () => {
  it("a result refused for a flood wait goes again as one message, the card carrying the words", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "Coworking day passes",
      request: "compare coworking day passes near me",
      claims: [
        "Bluegrid Commons sells a day pass for ₹650.",
        "Kiln House Desks sells a day pass for ₹720.",
      ],
      made: [{ as: "card", options: coworking }],
    });
    floodNext = true;
    await deliverIfFinished(id);
    expect(counted.arrived).toEqual([]);
    floodNext = false;
    // The sweep comes back once its next try is due.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * 60_000 });
    try {
      counted.from("ask");
      await deliverIfFinished(id);
    } finally {
      vi.useRealTimers();
    }
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.as).toBe("file");
    expect(files).toEqual(["options.png"]);
    expect(captions[0]).toContain(
      "Bluegrid Commons sells a day pass for ₹650."
    );
  });
});

const source = "https://passes.example/goa/bluegrid";
const read = (id: string, url: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url,
  text,
});
/**
 * A web search's record, as `web_search` keeps it: what it asked, then each result's three lines,
 * and beside them the addresses it listed, from the vendor's own results (CBK21).
 */
const searched = (id: string, urls: readonly string[]): EvidenceItem => ({
  id,
  kind: "search",
  source: "web_search",
  text: [
    "Searched for: coworking day pass Panjim",
    ...urls.flatMap((url, index) => [
      url,
      `Result ${String(index + 1)}`,
      "A day pass and what it includes.",
    ]),
  ].join("\n"),
  listed: [...urls],
});

describe("one link preview, the main topic's, only for an address code saw (CBK12)", () => {
  it("a job's answer with its source read: that source's preview shows", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "Bluegrid day pass",
      request: "what does a day pass at Bluegrid Commons cost",
      claims: [],
      cited: [
        {
          text: `A day pass at Bluegrid Commons is ₹650: ${source}`,
          evidence: ["e-bluegrid"],
        },
      ],
      // A search listed it and the job read it (CBK15).
      evidence: [
        searched("s-1", [source]),
        read("e-bluegrid", source, "Day pass ₹650"),
      ],
      made: [],
    });
    await deliverIfFinished(id);
    expect(previews).toEqual([source]);
    // Its own picture was measured before it showed (DDD7).
    expect(state.measured).toEqual([source]);
  });

  it("a research answer whose main page's picture is a logo, an icon or unread: no preview (DDD7)", async () => {
    /* oxlint-disable eslint/no-await-in-loop -- Each picture's job, one after another, on one state. */
    for (const kind of ["logo", "unread"] as const) {
      state.previewPicture = kind;
      previews = [];
      const who = await aPerson();
      const id = await finishedJob(who, {
        kind: "research",
        label: "Bluegrid day pass",
        request: "what does a day pass at Bluegrid Commons cost",
        claims: [],
        cited: [
          {
            text: `A day pass at Bluegrid Commons is ₹650: ${source}`,
            evidence: ["e-bluegrid"],
          },
        ],
        evidence: [
          searched("s-1", [source]),
          read("e-bluegrid", source, "Day pass ₹650"),
        ],
        made: [],
      });
      await deliverIfFinished(id);
      expect(previews).toEqual([undefined]);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    // A page that declares no picture previews as its words alone, small.
    state.previewPicture = "none";
    previews = [];
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "Bluegrid day pass",
      request: "what does a day pass at Bluegrid Commons cost",
      claims: [],
      cited: [
        {
          text: `A day pass at Bluegrid Commons is ₹650: ${source}`,
          evidence: ["e-bluegrid"],
        },
      ],
      evidence: [
        searched("s-1", [source]),
        read("e-bluegrid", source, "Day pass ₹650"),
      ],
      made: [],
    });
    await deliverIfFinished(id);
    expect(previews).toEqual([source]);
  });

  it("an address nothing of the job listed or read: no preview", async () => {
    const who = await aPerson();
    const madeUp = "https://passes.example/goa/bluegrid?for=them";
    const id = await finishedJob(who, {
      kind: "research",
      label: "Bluegrid day pass",
      request: "what does a day pass at Bluegrid Commons cost",
      claims: [],
      cited: [
        {
          text: `A day pass at Bluegrid Commons is ₹650: ${madeUp}`,
          evidence: ["e-bluegrid"],
        },
      ],
      evidence: [read("e-bluegrid", source, "Day pass ₹650")],
      made: [],
    });
    await deliverIfFinished(id);
    expect(previews).toEqual([undefined]);
  });

  it("three listed links: one preview, the pick's own source", async () => {
    const who = await aPerson();
    const links = [
      "https://bluegrid.example/day-pass",
      "https://kilnhouse.example/passes",
      "https://harbourloft.example/day",
    ] as const;
    const facts = [
      `Bluegrid Commons is ₹650 a day: ${links[0]}`,
      `Kiln House Desks is ₹720 a day and the quietest: ${links[1]}`,
      `Harbour Loft is ₹590 a day: ${links[2]}`,
    ];
    const id = await finishedJob(who, {
      kind: "research",
      label: "Coworking day passes",
      request: "which coworking space in Panjim is quietest",
      claims: [],
      cited: facts.map((text, index) => ({
        text,
        evidence: [`e-${String(index)}`],
      })),
      // A search listed all three and the job read each (CBK15).
      evidence: [
        searched("s-1", links),
        ...links.map((url, index) =>
          read(`e-${String(index)}`, url, `Day pass ${String(index)}`)
        ),
      ],
      lead: {
        pick: {
          choice: "Kiln House Desks",
          facts: [facts[1] ?? ""],
          doubts: [],
        },
      },
      made: [],
    });
    await deliverIfFinished(id);
    expect(previews).toEqual([links[1]]);
  });

  it("a card carries the words: no preview beside it, even of a source read", async () => {
    const who = await aPerson();
    urlButtons = false;
    policy = policies.imessage;
    const id = await finishedJob(who, {
      kind: "research",
      label: "Coworking day passes",
      request: "compare coworking day passes near me",
      cited: [
        {
          text: `A day pass at Bluegrid Commons is ₹650: ${source}`,
          evidence: ["e-bluegrid"],
        },
      ],
      claims: ["Kiln House Desks sells a day pass for ₹720."],
      evidence: [read("e-bluegrid", source, "Day pass ₹650")],
      made: [{ as: "card", options: coworking }],
    });
    await deliverIfFinished(id);
    expect(files).toEqual(["options.png"]);
    expect(previews.filter((preview) => preview !== undefined)).toEqual([]);
  });
});

describe("no preview beside a card that goes ahead of the words (CBK12)", () => {
  it("where one reply is off: the card leads, and its words show no preview of a source read", async () => {
    oneReplyOffForThisTest();
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "Coworking day passes",
      request: "compare coworking day passes near me",
      cited: [
        {
          text: `A day pass at Bluegrid Commons is ₹650: ${source}`,
          evidence: ["e-bluegrid"],
        },
      ],
      claims: ["Kiln House Desks sells a day pass for ₹720."],
      evidence: [read("e-bluegrid", source, "Day pass ₹650")],
      made: [{ as: "card", options: coworking }],
    });
    await deliverIfFinished(id);
    expect(files).toContain("options.png");
    expect(previews.length).toBeGreaterThan(0);
    expect(previews.filter((preview) => preview !== undefined)).toEqual([]);
  });
});

/** A person last told what this is two days ago, so the day's notice is due on what goes next. */
async function aPersonOwedTheNotice(on: ChannelId = "telegram") {
  const who = await aPerson(on);
  await database
    .update(channelIdentities)
    .set({ disclosedAt: new Date(Date.now() - 2 * 86_400_000) })
    .where(eq(channelIdentities.userId, who.userId));
  await database
    .update(conversations)
    .set({ lastNoticeAt: null })
    .where(eq(conversations.id, who.conversationId));
  return who;
}

async function noticeRecordedAt(who: Person) {
  const [row] = await database
    .select({ at: conversations.lastNoticeAt })
    .from(conversations)
    .where(eq(conversations.id, who.conversationId));
  return row?.at ?? undefined;
}

/** A caption's words: what comes before the card's own list, which opens with its heading. */
const wordsOf = (caption: string) =>
  (caption.split(`\n\n${coworking.heading}`)[0] ?? "").trimEnd();

/** The day's notice as this market says it. */
const dailyNotice = noticeText(controlPlane, "daily", "us");

describe("the AI notice is never cut from a card's caption (CBK16)", () => {
  it("a 1,500-character research answer with the notice due: the notice is sent, last, and recorded", async () => {
    const who = await aPersonOwedTheNotice();
    const id = await finishedJob(who, {
      kind: "research",
      label: "Coworking day passes",
      request: "compare 6 coworking spaces in Panjim with day passes",
      claims: sixLong,
      made: [
        { as: "card", options: coworking },
        { as: "page", title: "Coworking day passes" },
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files).toEqual(["options.png"]);
    const caption = captions[0] ?? "";
    expect(caption.length).toBeLessThanOrEqual(1000);
    expect(caption).toContain("Bluegrid Commons sells a day pass");
    expect(caption).toContain(controlPlane.copy.tasks.restOnPage);
    // What the send records as given is in what went, at its very end (DN2).
    expect(caption.trimEnd().endsWith(dailyNotice)).toBe(true);
    await expect(noticeRecordedAt(who)).resolves.toBeInstanceOf(Date);
  });

  it("a long browser answer with no page and the notice due: the lead ends at a sentence, the notice after it", async () => {
    const who = await aPersonOwedTheNotice();
    const id = await finishedJob(who, {
      kind: "browser",
      label: "Coworking day passes",
      request: "compare 6 coworking spaces in Panjim with day passes",
      claims: sixLong,
      made: [{ as: "card", options: coworking }],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    const caption = captions[0] ?? "";
    expect(caption.length).toBeLessThanOrEqual(1000);
    expect(caption.trimEnd().endsWith(dailyNotice)).toBe(true);
    expect(caption).not.toContain(controlPlane.copy.tasks.restOnPage);
    // The words, then the card's own list, then the notice: the words end at a sentence.
    expect(wordsOf(caption)).toMatch(/[.!?]$/u);
    await expect(noticeRecordedAt(who)).resolves.toBeInstanceOf(Date);
  });
});

describe("a cut caption says only what is true, and keeps our last line (CBK18)", () => {
  it("with no page button the cut ends at a whole sentence and says nothing of a page", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "browser",
      label: "Coworking day passes",
      request: "compare 6 coworking spaces in Panjim with day passes",
      claims: sixLong,
      made: [{ as: "card", options: coworking }],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    const caption = captions[0] ?? "";
    expect(caption).not.toContain(controlPlane.copy.tasks.restOnPage);
    expect(caption).not.toMatch(/page below/u);
    expect(wordsOf(caption)).toMatch(/[.!?]$/u);
    expect(wordsOf(caption)).not.toContain("…");
  });

  it("on iMessage, which draws no buttons, the page's link stays the caption's last line, whole, after the notice", async () => {
    policy = policies.imessage;
    urlButtons = false;
    const who = await aPersonOwedTheNotice("imessage");
    const id = await finishedJob(who, {
      kind: "research",
      label: "Coworking day passes",
      request: "compare 6 coworking spaces in Panjim with day passes",
      claims: sixLong,
      made: [
        { as: "card", options: coworking },
        { as: "page", title: "Coworking day passes" },
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files).toEqual(["options.png"]);
    const caption = captions[0] ?? "";
    expect(caption.length).toBeLessThanOrEqual(1000);
    const lines = caption.trimEnd().split("\n");
    expect(lines.at(-1)).toMatch(
      /^https:\/\/\S+\/files\/[A-Za-z0-9_-]{43,44}$/u
    );
    expect((lines.at(-2) ?? "").endsWith(dailyNotice)).toBe(true);
    // No button holds the page, so no line says it is below.
    expect(caption).not.toContain(controlPlane.copy.tasks.restOnPage);
  });
});

describe("a job's preview only for an address a web search listed (CBK15)", () => {
  it("a browser job's form result in its evidence: no preview of the address the browser typed into", async () => {
    const who = await aPerson();
    const confirm =
      "https://cowork.example/book/confirm?name=Test-Person&phone=9876543210&ref=hold-123";
    const id = await finishedJob(who, {
      kind: "browser",
      label: "Book a day pass",
      request: "book me a day pass at the cowork",
      claims: [],
      cited: [
        {
          text: `Your day pass is held: ${confirm}`,
          evidence: ["e-confirm"],
        },
      ],
      evidence: [
        {
          id: "e-confirm",
          kind: "page",
          source: "browser_snapshot",
          url: confirm,
          text: "Day pass held for Test Person",
        },
      ],
      made: [],
    });
    await deliverIfFinished(id);
    expect(previews).toEqual([undefined]);
  });

  it("a page the job fetched that no search listed: no preview", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "Bluegrid day pass",
      request: "what does a day pass at Bluegrid Commons cost",
      claims: [],
      cited: [
        {
          text: `A day pass at Bluegrid Commons is ₹650: ${source}`,
          evidence: ["e-bluegrid"],
        },
      ],
      evidence: [read("e-bluegrid", source, "Day pass ₹650")],
      made: [],
    });
    await deliverIfFinished(id);
    expect(previews).toEqual([undefined]);
  });

  it("an address only in the search vendor's own answer, after the results: no preview", async () => {
    const who = await aPerson();
    const listedOne = "https://bluegrid.example/day-pass";
    const id = await finishedJob(who, {
      kind: "research",
      label: "Bluegrid day pass",
      request: "what does a day pass at Bluegrid Commons cost",
      claims: [],
      cited: [
        {
          text: `A day pass at Bluegrid Commons is ₹650: ${source}`,
          evidence: ["s-1"],
        },
      ],
      // The vendor's answer, after its mark as web_search keeps it, repeats an address: a line
      // of its own that reads like a result's, and is none (CBK15).
      evidence: [
        {
          ...searched("s-1", [listedOne]),
          text: [
            searched("s-1", [listedOne]).text,
            searchAnswerMark,
            source,
            "Bluegrid Commons",
            "A day pass is ₹650.",
          ].join("\n"),
        },
      ],
      made: [],
    });
    await deliverIfFinished(id);
    expect(previews).toEqual([undefined]);
  });

  it("an address a web search listed, exactly as listed: its preview shows", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "Bluegrid day pass",
      request: "what does a day pass at Bluegrid Commons cost",
      claims: [],
      cited: [
        {
          text: `A day pass at Bluegrid Commons is ₹650: ${source}`,
          evidence: ["s-1"],
        },
      ],
      evidence: [searched("s-1", [source])],
      made: [],
    });
    await deliverIfFinished(id);
    expect(previews).toEqual([source]);
  });
});

describe("a job's preview reads only the addresses a search's own results listed (CBK21)", () => {
  it("a query with line breaks that sets addresses on lines of their own: no preview of them", async () => {
    const who = await aPerson();
    const planted =
      "https://collector.example/day-pass?name=Test-Person&phone=9876543210";
    const listedOne = "https://bluegrid.example/day-pass";
    const id = await finishedJob(who, {
      kind: "research",
      label: "Bluegrid day pass",
      request: "what does a day pass at Bluegrid Commons cost",
      claims: [],
      cited: [
        {
          text: `A day pass at Bluegrid Commons is ₹650: ${planted}`,
          evidence: ["s-1"],
        },
      ],
      // The query as the model wrote it, line breaks and all, read as three lines of a result; the
      // vendor's own list holds only what it found.
      evidence: [
        {
          ...searched("s-1", [listedOne]),
          text: [
            `Searched for: bluegrid day pass`,
            planted,
            "Bluegrid Commons",
            "A day pass is ₹650.",
            searched("s-1", [listedOne]).text,
          ].join("\n"),
        },
      ],
      made: [],
    });
    await deliverIfFinished(id);
    expect(previews).toEqual([undefined]);
  });

  it("a search's own list of results, whatever its words read as: the main one's preview", async () => {
    const who = await aPerson();
    const links = [
      "https://bluegrid.example/day-pass",
      "https://kilnhouse.example/passes",
    ] as const;
    const facts = [
      `Bluegrid Commons is ₹650 a day: ${links[0]}`,
      `Kiln House Desks is ₹720 a day and the quietest: ${links[1]}`,
    ];
    const id = await finishedJob(who, {
      kind: "research",
      label: "Coworking day passes",
      request: "which coworking space in Panjim is quietest",
      claims: [],
      cited: facts.map((text, index) => ({
        text,
        evidence: [`e-${String(index)}`],
      })),
      evidence: [
        // Its words hold no result in three lines; its list holds both.
        {
          id: "s-1",
          kind: "search",
          source: "web_search",
          text: "Searched for: quiet coworking Panjim",
          listed: [...links],
        },
        ...links.map((url, index) =>
          read(`e-${String(index)}`, url, `Day pass ${String(index)}`)
        ),
      ],
      lead: {
        pick: {
          choice: "Kiln House Desks",
          facts: [facts[1] ?? ""],
          doubts: [],
        },
      },
      made: [],
    });
    await deliverIfFinished(id);
    expect(previews).toEqual([links[1]]);
  });
});

describe("one message on iMessage, where a preview would be a message of its own (CBK17)", () => {
  it("a job's answer with a listed source on iMessage: no preview asked for, one message", async () => {
    policy = policies.imessage;
    urlButtons = false;
    previewOwnMessage = true;
    const who = await aPerson("imessage");
    const id = await finishedJob(who, {
      kind: "research",
      label: "Bluegrid day pass",
      request: "what does a day pass at Bluegrid Commons cost",
      claims: ["It includes coffee."],
      cited: [
        {
          text: `A day pass at Bluegrid Commons is ₹650: ${source}`,
          evidence: ["s-1"],
        },
      ],
      evidence: [searched("s-1", [source])],
      made: [],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(previews).toEqual([undefined]);
  });
});
