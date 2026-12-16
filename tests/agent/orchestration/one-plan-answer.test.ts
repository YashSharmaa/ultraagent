/**
 * One plan answers once (decisions SXS2-P3b-1, SXS2-P3b-2, SXS2-P3b-7 and SXS2-P3b-8), on real SQL
 * (PGlite with the tree's schema), the real fan-in, result delivery and senders, to a fake channel
 * that counts each message a person sees. The acceptance run's 19 asked for flights and a beachside
 * stay for two "and give me the total", and got two unconnected answers six minutes apart, no
 * chosen stay and no total. Here the flights part and the stay part of one plan end, and one answer
 * goes, as one message where one reply holds: its parts' cards drawn as one picture where a
 * renderer can, else the first part's card, carrying the words, every card's list and its links,
 * led by the total code worked out from each part's kept row and what its price is for, its working
 * shown, and each part's pick. A part still running at the deadline is named, and no total is
 * given without it. And a site's refusal picture, kept with a job (SXS2-P3b-3), goes only with a
 * result that found nothing. Made-up places, prices and links only.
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
import { workerKinds } from "@core/orchestration/kinds";
import type { TaskKind } from "@core/orchestration/kinds";
import type { EvidenceItem, KeptOptions } from "@core/orchestration/report";
import type { SettledLead } from "@core/orchestration/pick";
import type { ConversationPolicy, ConversationRef } from "@core/ports/channel";
import { channelIdentities } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import { createMadeFile, unsentFilesOfTasks } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  createTask,
  moveTask,
  saveEvidence,
  saveTaskReport,
} from "@db/services/tasks";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { seedRegistry } from "@tests/helpers/prompts";
import { jobWords } from "@tests/helpers/job-words";
import { messageCount } from "@tests/helpers/outbound-count";
import type { MessageCount } from "@tests/helpers/outbound-count";

interface State {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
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

const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const client = new PGlite();
const database = drizzle(client);

/** What the composer writes from what stood: the kept claims, as one model would put them. */
let composed: string | undefined;

let counted: MessageCount = messageCount();
/** Each file or picture that went, in order, and the words of each words message. */
let files: string[] = [];
let said: string[] = [];
/** The buttons each file went with, by its name. */
let buttonsOf = new Map<string, readonly string[]>();
/** A renderer and a picture reader of ours here, so a plan's cards are drawn as one. */
let drawsCards = false;
/** A kept picture's bytes: a PNG's opening where cards can be read, else three bytes of nothing. */
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

const policy: ConversationPolicy = {
  canSendFreeform: true,
  canInitiate: "yes",
  budget: { minGapMs: 1000 },
};

const channel = {
  policy: async () => policy,
  capabilities: async () => ({
    thumbnail: "none",
    buttons: {
      url: "native",
      app: "none",
      copy: "native",
      callback: "native",
    },
    media: { image: { out: "native", in: "native" } },
  }),
  acknowledge: async () => ({ mode: "native" as const }),
  showWorking: async () => ({ mode: "native" as const }),
  stopWorking: async () => ({ mode: "native" as const }),
  say: async (
    _conversation: ConversationRef,
    bubbles: readonly { readonly text: string }[],
    options: { readonly idempotencyKey: string }
  ) => {
    counted.bubbles(bubbles.map(({ text }) => text));
    said.push(bubbles.map(({ text }) => text).join("\n"));
    return bubbles.map((_, index) => ({
      mode: "native" as const,
      id: `${options.idempotencyKey}:${String(index)}`,
    }));
  },
  askChoice: async (_conversation: ConversationRef, prompt: string) => {
    counted.one("ask", prompt);
    said.push(prompt);
    return { mode: "native" as const, id: "ask" };
  },
  sendFile: async (
    _conversation: ConversationRef,
    file: { readonly name: string },
    options: {
      readonly caption?: string | undefined;
      readonly links?: readonly { readonly url: string }[] | undefined;
    }
  ) => {
    counted.one("file", options.caption ?? "");
    files.push(file.name);
    buttonsOf.set(
      file.name,
      (options.links ?? []).map(({ url }) => url)
    );
    if (options.caption !== undefined) said.push(options.caption);
    return { mode: "native" as const, id: file.name };
  },
  sendAlbum: async (
    _conversation: ConversationRef,
    album: readonly { readonly name: string }[],
    options: { readonly caption?: string | undefined }
  ) => {
    counted.one("file", options.caption ?? "");
    files.push(...album.map(({ name }) => name));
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
    // The real registry on its deployed seeds: the composer is worded as production words it.
    prompts: seedRegistry,
    source: { effective: async () => ({ plane: controlPlane }) },
    stackFor: () => ({
      channel,
      blob: {
        get: async () => (drawsCards ? png : new Uint8Array([1, 2, 3])),
        put: async () => undefined,
        delete: async () => undefined,
      },
      // Where cards are drawn here: each part's card read as it is, and the plan's drawn as one.
      get media() {
        return drawsCards
          ? {
              normalizeImage: async () => ({
                bytes: png,
                mediaType: "image/png" as const,
                width: 1440,
                height: 900,
                droppedFrames: 0,
              }),
            }
          : undefined;
      },
      get browser() {
        return drawsCards
          ? {
              renderCard: async () => ({
                bytes: png,
                mediaType: "image/png" as const,
                width: 1440,
                height: 1824,
              }),
            }
          : undefined;
      },
      connectorFor: () => ({ unaskable: async () => [] }),
      llm: {
        // The composer says what stood; the decision layer is never there in time.
        complete: async () => {
          if (composed === undefined) throw new Error("No composer here.");
          return { text: composed };
        },
        decide: async () => {
          throw new Error("Late.");
        },
      },
    }),
    ledger: { require: async () => undefined, record: async () => undefined },
    meter: { flush: async () => undefined },
    telemetry: {
      metric: () => undefined,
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
  files = [];
  said = [];
  buttonsOf = new Map();
  drawsCards = false;
  composed = undefined;
});

let people = 0;

async function aPerson() {
  people += 1;
  const externalId = `vc-plan-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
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
    channel: "telegram",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "us",
  });
  return { userId: identity.userId, conversationId };
}

type Person = Awaited<ReturnType<typeof aPerson>>;

/** A picture a job's tools kept for its result, under the root, as they name it. */
async function keepPicture(
  who: Person,
  rootId: string,
  name: string,
  title: string,
  /** Where its rows open, as a card keeps them (CD5). */
  sources: readonly { readonly title: string; readonly url: string }[] = []
) {
  const id = randomUUID();
  const at = Date.now();
  await createMadeFile(database, {
    id,
    conversationId: who.conversationId,
    userId: who.userId,
    market: "us",
    taskId: rootId,
    bytes: 3,
    blobKey: `made/${id}`,
    expiresAt: new Date(at + 86_400_000),
    kind: "image",
    format: "png",
    name,
    mediaType: "image/png",
    title,
    page:
      sources.length === 0
        ? undefined
        : { checkedAt: at, sources: [...sources] },
  });
}

interface PartSpec {
  readonly kind: TaskKind;
  readonly label: string;
  readonly options?: KeptOptions | undefined;
  readonly claims?: readonly string[] | undefined;
  /** Stopped at its deadline before it could hand anything back. */
  readonly late?: true | undefined;
  /** Its answer's lead as its judge settled it: its pick and why, or that none is named. */
  readonly lead?: SettledLead | undefined;
}

const sha8 = (id: string) => id.replaceAll("-", "").slice(0, 8);

/**
 * One plan's root and its parts as the start writes them (`createTask` with each part's kind, and
 * its errand), each part then ended as the spec says, its card kept as its tools keep it.
 */
async function aPlan(who: Person, request: string, parts: readonly PartSpec[]) {
  const at = Date.now();
  const kinds = parts.map((part) => {
    const spec = workerKinds[part.kind];
    return {
      kind: part.kind,
      label: part.label,
      grantedTools: [...spec.tools],
      readOnly: spec.readOnly,
      stepLimit: spec.stepLimit,
      deadlineAt: new Date(at + spec.deadlineMs),
      askedMicros: spec.budgetMicros,
      firstStepMicros: spec.firstStepMicros,
    };
  });
  const created = await createTask(database, {
    conversationId: who.conversationId,
    userId: who.userId,
    market: "us",
    channel: "telegram",
    subjectHash: `plan${String(people).padStart(12, "0")}`,
    originTurnKey: `turn-plan-${String(people)}`,
    kind: "research",
    label: "Goa trip for two",
    // Its words by their pieces, as a job keeps them (PRG238).
    ...jobWords({
      request,
      assignment: "A short trip for two to Goa.",
      parts: parts.map((part) => `${part.label} for two.`),
    }),
    vouchedHosts: [],
    partKinds: kinds,
    grantedTools: [],
    readOnly: false,
    tainted: false,
    stepLimit: workerKinds.research.stepLimit,
    deadlineAt: new Date(at + 15 * 60_000),
    askedMicros: kinds.reduce((sum, part) => sum + part.askedMicros, 0),
    ceiling: undefined,
    limits: controlPlane.markets.us?.tasks ?? fail("no limits"),
    traceIdFor: () => randomUUID().replaceAll("-", ""),
    now: at,
    errand: {
      label: "Goa trip for two",
      partLabels: parts.map((part) => part.label),
      plan: {
        kind: "research",
        label: "Goa trip for two",
        partKinds: parts.map((part) => part.kind),
        vouchedHosts: [],
      },
    },
  });
  if (created.outcome !== "created") throw new Error("Not created.");
  const rootId = created.root.id;
  /* oxlint-disable eslint/no-await-in-loop -- Each part in its order. */
  for (const [index, part] of parts.entries()) {
    const id = created.workers[index]?.id ?? fail("no part");
    await moveTask(database, { taskId: id, to: "running", now: at });
    if (part.options !== undefined) {
      const evidence: EvidenceItem = {
        id: `eopt${sha8(id)}`,
        kind: "options",
        source: "report_options",
        url: part.options.offers[0]?.link,
        text: JSON.stringify(part.options),
      };
      await saveEvidence(database, { taskId: id, items: [evidence] });
      await keepPicture(
        who,
        rootId,
        `options.${sha8(id)}.png`,
        part.options.heading,
        part.options.offers.flatMap(({ title, link }) =>
          link === undefined ? [] : [{ title, url: link }]
        )
      );
    }
    if (part.late === true) {
      await moveTask(database, {
        taskId: id,
        to: "failed",
        now: at,
        stopReason: "deadline",
      });
      continue;
    }
    const claims = (part.claims ?? []).map((text) => ({
      text,
      evidence: [],
    }));
    await saveTaskReport(database, {
      taskId: id,
      report: { claims, could_not_check: [] },
    });
    await moveTask(database, { taskId: id, to: "judging", now: at });
    await moveTask(database, {
      taskId: id,
      to: "done",
      now: at,
      verdict: "pass",
      judged: {
        kept: claims,
        hedged: [],
        marked: false,
        incomplete: false,
        couldNotCheck: [],
        honest: false,
        lead: part.lead,
      },
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return rootId;
}

function fail(why: string): never {
  throw new Error(why);
}

const flights: KeptOptions = {
  heading: "Bengaluru to Goa, 18 to 21 December",
  vertical: "flight",
  offers: [
    {
      id: "e1:1",
      title: "IndiGo",
      supplier: "IndiGo",
      price: { amountMinor: 1_917_600, currency: "INR" },
      startsAt: "2026-12-18T15:30",
      endsAt: "2026-12-18T16:50",
      link: "https://fares.example/blr-goi",
      priceBasis: { shown: "round trip for 2 adults", people: 2 },
    },
    {
      id: "e1:2",
      title: "Akasa Air",
      supplier: "Akasa Air",
      price: { amountMinor: 2_082_000, currency: "INR" },
      link: "https://fares.example/blr-goi",
      priceBasis: { shown: "round trip for 2 adults", people: 2 },
    },
  ],
};

const stays: KeptOptions = {
  heading: "North Goa stays, 18 to 21 December",
  vertical: "stay",
  offers: [
    {
      id: "e2:1",
      title: "La Baga Beach Hotel",
      supplier: "La Baga Beach Hotel",
      price: { amountMinor: 504_000, currency: "INR" },
      startsAt: "2026-12-18",
      endsAt: "2026-12-21",
      link: "https://stays.example/la-baga",
      priceBasis: { shown: "per night", per: "night" },
    },
    {
      id: "e2:2",
      title: "Lotus Sutra",
      supplier: "Lotus Sutra",
      price: { amountMinor: 448_300, currency: "INR" },
      startsAt: "2026-12-18",
      endsAt: "2026-12-21",
      link: "https://stays.example/lotus-sutra",
      priceBasis: { shown: "per night", per: "night" },
    },
  ],
};

const trip =
  "Plan a short trip for two: Bengaluru to Goa, flying out Friday 18 December and back Monday 21 December. Find the best value direct flights and a nice beachside stay in North Goa under ₹9,000 a night, and give me the total.";

describe("one plan, one answer (19)", () => {
  it("flights and a stay for two give one message: the first part's card carries the words, every card's list and links, led by the total and its working", async () => {
    const who = await aPerson();
    const rootId = await aPlan(who, trip, [
      {
        kind: "flight",
        label: "Flights",
        options: flights,
        claims: ["IndiGo flies Bengaluru to Goa direct at 15:30."],
      },
      {
        kind: "browser",
        label: "North Goa stay",
        options: stays,
        claims: ["La Baga Beach Hotel is on Baga beach."],
      },
    ]);
    composed =
      "IndiGo flies Bengaluru to Goa direct at 15:30. La Baga Beach Hotel is on Baga beach.";
    await deliverIfFinished(rootId);
    // One message where one reply holds (ONR5): never a card a part, then the words.
    expect(counted.arrived).toHaveLength(1);
    expect(counted.arrived[0]?.as).toBe("file");
    expect(files).toHaveLength(1);
    const [words = ""] = said;
    // No part named a pick: the options counted are said as each card's first, never as picks.
    expect(words).toContain(
      "Total for the first on each card, IndiGo and La Baga Beach Hotel: ₹34,296 (₹19,176 + ₹5,040 × 3 nights)."
    );
    expect(words).toContain("IndiGo flies Bengaluru to Goa direct at 15:30.");
    expect(words).toContain("La Baga Beach Hotel is on Baga beach.");
    // Both cards' lists and every option's link go with it, and the other card is held, never sent.
    expect(words).toContain(flights.heading);
    expect(words).toContain(stays.heading);
    const [shown = ""] = files;
    expect(buttonsOf.get(shown)).toEqual(
      expect.arrayContaining([
        "https://fares.example/blr-goi",
        "https://stays.example/la-baga",
        "https://stays.example/lotus-sutra",
      ])
    );
    const unsent = (await unsentFilesOfTasks(database, [rootId])).map(
      ({ name }) => name
    );
    expect(unsent).toHaveLength(1);
    expect(unsent[0]).toMatch(/^options\.[0-9a-f]{8}\.png$/u);
    expect(unsent).not.toContain(shown);
  });

  it("draws its parts' cards as one picture where a renderer can, and that one message stands for every card", async () => {
    drawsCards = true;
    const who = await aPerson();
    const rootId = await aPlan(who, trip, [
      {
        kind: "flight",
        label: "Flights",
        options: flights,
        claims: ["IndiGo flies Bengaluru to Goa direct at 15:30."],
      },
      {
        kind: "browser",
        label: "North Goa stay",
        options: stays,
        claims: ["La Baga Beach Hotel is on Baga beach."],
      },
    ]);
    composed = "IndiGo flies Bengaluru to Goa direct at 15:30.";
    await deliverIfFinished(rootId);
    expect(counted.arrived).toHaveLength(1);
    expect(files).toEqual(["options.plan.png"]);
    expect(said[0]).toContain("Total for the first on each card");
    expect(buttonsOf.get("options.plan.png")).toEqual(
      expect.arrayContaining([
        "https://fares.example/blr-goi",
        "https://stays.example/la-baga",
      ])
    );
    // Every part's card went with it: nothing of the plan is left to go after.
    expect(await unsentFilesOfTasks(database, [rootId])).toEqual([]);
  });

  it("leads with each part's own pick, counts the pick a flight part's words lead with, names the taxes a page said are extra, and lets a part that prices nothing hold nothing back (the step's cold checks)", async () => {
    const who = await aPerson();
    const taxed: KeptOptions = {
      ...stays,
      offers: stays.offers.map((offer) => ({
        ...offer,
        priceBasis: {
          shown: "per night, taxes extra",
          per: "night" as const,
          taxes: "excluded" as const,
        },
      })),
    };
    const rootId = await aPlan(
      who,
      "A short trip for two: Bengaluru to Goa, 18 to 21 December. Flights under ₹20,000 and a beachside stay under ₹9,000 a night, plus a few things to do, and give me the total.",
      [
        {
          kind: "flight",
          label: "Flights",
          options: flights,
          claims: [
            "#2 Akasa Air is the best value: nonstop at 21:15, ₹20,820 for 2 adults.",
          ],
        },
        {
          kind: "browser",
          label: "North Goa stay",
          options: taxed,
          claims: ["La Baga Beach Hotel is on Baga beach."],
        },
        {
          kind: "research",
          label: "Things to do",
          claims: ["Baga beach has water sports from ₹1,500 a person."],
        },
      ]
    );
    composed =
      "Akasa Air is nonstop at 21:15. La Baga Beach Hotel is on Baga beach. Baga beach has water sports from ₹1,500 a person.";
    await deliverIfFinished(rootId);
    expect(counted.arrived).toHaveLength(1);
    const [words = ""] = said;
    expect(words).toContain(
      "Flights: number 2 on its card is Akasa Air at ₹20,820."
    );
    expect(words).toContain(
      "Total for Akasa Air and La Baga Beach Hotel (first on its card): ₹35,940 (₹20,820 + ₹5,040 × 3 nights), before the taxes on La Baga Beach Hotel, which are extra."
    );
    // The flights' cap is theirs, not the trip's: no total is said to be over it.
    expect(words).not.toContain("over your budget");
    // Things to do priced nothing, and holds no total back.
    expect(words).not.toContain("I can't add up a total");
  });

  it("says each part's own pick and why, or that it named none, and never a total's option as a pick it is not (the step's cold checks)", async () => {
    const who = await aPerson();
    const rootId = await aPlan(who, trip, [
      {
        kind: "flight",
        label: "Flights",
        options: flights,
        claims: ["IndiGo flies Bengaluru to Goa direct at 15:30."],
        lead: { pick: "unsettled" },
      },
      {
        kind: "browser",
        label: "North Goa stay",
        options: stays,
        claims: ["La Baga Beach Hotel is on Baga beach."],
        lead: {
          pick: {
            choice: "La Baga Beach Hotel",
            reason: "It is on Baga beach.",
            facts: ["La Baga Beach Hotel is on Baga beach."],
            doubts: [],
          },
        },
      },
    ]);
    composed = "La Baga Beach Hotel is on Baga beach.";
    await deliverIfFinished(rootId);
    expect(counted.arrived).toHaveLength(1);
    const [words = ""] = said;
    expect(words).toContain(
      "Flights: I haven't named a pick, because nothing I found backs one over the others."
    );
    expect(words).toContain(
      "North Goa stay, my pick: La Baga Beach Hotel. It is on Baga beach."
    );
    // The flights' first is counted as that, never as a pick beside the line that names none.
    expect(words).toContain(
      "Total for IndiGo (first on its card) and La Baga Beach Hotel: ₹34,296 (₹19,176 + ₹5,040 × 3 nights)."
    );
  });

  it("names a part still running at the deadline, and gives no total without it", async () => {
    const who = await aPerson();
    const rootId = await aPlan(who, trip, [
      {
        kind: "flight",
        label: "Flights",
        options: flights,
        claims: ["IndiGo flies Bengaluru to Goa direct at 15:30."],
      },
      { kind: "browser", label: "North Goa stay", late: true },
    ]);
    composed = "IndiGo flies Bengaluru to Goa direct at 15:30.";
    await deliverIfFinished(rootId);
    const all = said.join("\n");
    expect(all).not.toContain("Total for");
    expect(all).toContain(
      "Without North Goa stay, I can't give the whole plan's total."
    );
    expect(all).toContain("I couldn't finish North Goa stay");
    expect(all).toContain("IndiGo flies Bengaluru to Goa direct at 15:30.");
  });
});

describe("a site's refusal picture waits for the result (18)", () => {
  /** One finished browser job, as `deliverIfFinished` reads it, with what its tools kept. */
  async function aJob(
    who: Person,
    input: { readonly claims: readonly string[]; readonly card: boolean }
  ) {
    const id = randomUUID();
    const spec = workerKinds.browser;
    const at = Date.now();
    await database.insert(backgroundTasks).values({
      id,
      rootId: id,
      conversationId: who.conversationId,
      userId: who.userId,
      market: "us",
      channel: "telegram",
      subjectHash: "h",
      originTurnKey: `turn-${id}`,
      kind: "browser",
      label: "Birthday dinner in Indiranagar",
      request:
        "Book me a table for 4 this Saturday at 8pm, somewhere nice in Indiranagar.",
      assignment: "A table for 4, Saturday 8pm, Indiranagar.",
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
    await keepPicture(
      who,
      id,
      "refused.png",
      "What tables.example showed my browser instead of the page."
    );
    if (input.card) {
      await keepPicture(who, id, "options.png", "Indiranagar dinner");
    }
    const claims = input.claims.map((text) => ({ text, evidence: [] }));
    await saveTaskReport(database, {
      taskId: id,
      report: { claims, could_not_check: [] },
    });
    await moveTask(database, { taskId: id, to: "judging", now: at });
    await moveTask(database, {
      taskId: id,
      to: "done",
      now: at,
      verdict: claims.length > 0 ? "pass" : "unsupported",
      judged: {
        kept: claims,
        hedged: [],
        marked: false,
        incomplete: false,
        couldNotCheck: [],
        honest: claims.length === 0,
      },
    });
    return id;
  }

  it("never goes beside what the job found: a blocked site, then a card", async () => {
    const who = await aPerson();
    const id = await aJob(who, {
      claims: ["Rangi Rangi in Indiranagar is a vegetarian restaurant."],
      card: true,
    });
    composed = "Rangi Rangi in Indiranagar is a vegetarian restaurant.";
    await deliverIfFinished(id);
    expect(files).toContain("options.png");
    expect(files).not.toContain("refused.png");
    // Held, never sent: it is still the job's, unsent, and goes no other way.
    expect(
      (await unsentFilesOfTasks(database, [id])).map(({ name }) => name)
    ).toEqual(["refused.png"]);
  });

  it("goes with the result, ahead of its words, where the job found nothing", async () => {
    const who = await aPerson();
    const id = await aJob(who, { claims: [], card: false });
    await deliverIfFinished(id);
    expect(files).toEqual(["refused.png"]);
    expect(counted.arrived[0]?.as).toBe("file");
  });
});
