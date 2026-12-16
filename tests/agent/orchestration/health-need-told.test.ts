/**
 * A health need they let us keep reaches the phone in the message itself (decision SXR3I-92), on
 * real SQL (PGlite with the tree's schema), the real fan-in, result delivery and carriers, to a fake
 * channel that counts each separate message a person sees (`tests/helpers/outbound-count.ts`).
 *
 * Gate 3 and the triage's rerun 2 of e2e-memory's allergy scenario: the worker's report had a
 * "Peanut allergy" part, the peanut-sauce claim and the gap "Peanut cross-contact cannot be ruled
 * out."; the judge supported them; the phone got the pick, its address, a refused site and the
 * double-check line, and the rest only in the page sent as a file. That report is replayed here, and
 * each way a hand-back reaches the phone is held to the same: a caption that would be cut, a page
 * with no public link, a card of options, a photo, an album and plain text. Only the decision layer
 * (its seeds' questions, answered by a stand-in that reads the line it is asked about), the screen,
 * the composer and the second look's queue are stood in for. Made-up places and links.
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
import { assemblePage } from "@core/pages/assemble";
import { pageInputSchema } from "@core/pages/model";
import { workerKinds } from "@core/orchestration/kinds";
import type { TaskKind } from "@core/orchestration/kinds";
import type { SettledLead } from "@core/orchestration/pick";
import type { EvidenceItem, WorkerClaim } from "@core/orchestration/report";
import type { ConversationPolicy, ConversationRef } from "@core/ports/channel";
import type {
  DecideAnswer,
  DecideRequest,
  DecideResult,
} from "@core/ports/llm";
import { groupChats } from "@db/schema/groups";
import { channelIdentities, conversations } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import type * as results from "@agent/lib/documents/results";
import type * as origin from "@shared/environment/origin";
import { createMadeFile, unsentFilesOfTasks } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, saveEvidence, saveTaskReport } from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { messageCount } from "@tests/helpers/outbound-count";
import type { MessageCount } from "@tests/helpers/outbound-count";
import { seedRegistry } from "@tests/helpers/prompts";

/** What the second look's queue was handed: whether the words that landed told them a line. */
interface Heard {
  readonly told: (text: string) => boolean;
  readonly names: (name: string) => boolean;
  readonly uncut: boolean;
}

interface State {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
  /** No address a phone can open, as on the lanes with no public files origin (LK1). */
  noAddress: boolean;
  /** The job's page, kept as its result file, as the live run's was (`prepareResultFile`). */
  keptPage: string | undefined;
  /** What each delivery handed the second look's queue (SLK1). */
  heard: (Heard | undefined)[];
}

const state = vi.hoisted((): State => ({
  noAddress: true,
  keptPage: undefined,
  heard: [],
}));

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
vi.mock("@shared/environment/origin", async (importOriginal) => {
  const real = await importOriginal<typeof origin>();
  return {
    ...real,
    publicFilesOrigin: () =>
      state.noAddress ? undefined : "https://files.example",
  };
});
// The page goes as the job's result file where the case keeps one, as the live run's did; every
// carrier and sender stays the real one.
vi.mock("@agent/lib/documents/results", async (importOriginal) => {
  const real = await importOriginal<typeof results>();
  return {
    ...real,
    prepareResultFile: async (root: { readonly id: string }) => {
      if (state.keptPage === undefined || state.database === undefined) {
        return undefined;
      }
      const row = (await unsentFilesOfTasks(state.database, [root.id])).find(
        (file) => file.id === state.keptPage
      );
      return row === undefined ? undefined : { row, url: "" };
    },
  };
});
vi.mock("@agent/lib/orchestration/second-look", () => ({
  concludeSecondLook: async () => undefined,
  queueSecondLookQuietly: async (
    _root: TaskRow,
    _workers: readonly TaskRow[],
    heard?: Heard
  ) => {
    state.heard.push(heard);
  },
}));

const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const client = new PGlite();
const database = drizzle(client);

let counted: MessageCount = messageCount();
let files: string[] = [];
let albums = 0;
/** The decision layer's chance that a kept need bears on what they asked. */
let bears = 0.95;
/** The need questions go unanswered, as a late or failed call. */
let needsUnread = false;
/** The chance the cut part of a hand-back was asked for: the live run's 0.06. */
let asked = 0.06;

/** Letters and digits alone, to find one text inside another. */
const plain = (text: string) =>
  text.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, "");
const holds = (sent: string | undefined, line: string) =>
  plain(sent ?? "").includes(plain(line));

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
    options: { readonly caption?: string | undefined }
  ) => {
    counted.one("file", options.caption ?? "");
    files.push(file.name);
    return { mode: "native" as const, id: file.name };
  },
  sendAlbum: async (
    _conversation: ConversationRef,
    album: readonly { readonly name: string }[],
    options: { readonly caption?: string | undefined }
  ) => {
    // One message to the person: an album under one caption.
    counted.one("file", options.caption ?? "");
    albums += 1;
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

/** The page each job kept, by its blob's key, as `keepResearchPage` stores one. */
const kept = new Map<string, Uint8Array>();

function storedPage(title: string, line: string) {
  return new TextEncoder().encode(
    JSON.stringify(
      assemblePage(
        pageInputSchema.parse({
          kind: "report",
          title,
          summary: "What was compared, and where it came from.",
          sections: [
            { heading: "What stood", blocks: [{ type: "text", text: line }] },
          ],
        }),
        {
          checkedAt: Date.now(),
          until: Date.now() + 86_400_000,
          madeBy: "made by Testbot, an AI agent",
          seen: new Map(),
          leftOff: { email: "[email left off]", number: "[number left off]" },
        }
      )
    )
  );
}

/** Every text a request hands the model, joined. */
function handed(request: DecideRequest) {
  return request.input
    .flatMap((message) =>
      message.content.flatMap((part) =>
        "text" in part ? [String(part.text)] : []
      )
    )
    .join("\n");
}

/**
 * The decision layer as a model that reads the line it is asked about: a line on peanuts, an
 * allergy or cross-contact tells of the kept need, any other does not. Every other question but
 * the asked-rest reading goes unanswered.
 */
async function decide(request: DecideRequest): Promise<DecideResult> {
  const text = handed(request);
  const lines = /<lines>\n([\s\S]*?)\n<\/lines>/u.exec(text)?.[1] ?? "";
  const lineOf = (at: number) =>
    lines
      .split("\n")
      .find((line) => line.startsWith(`${String(at)}. `))
      ?.slice(`${String(at)}. `.length) ?? "";
  const answers = request.questions.flatMap(({ id }): DecideAnswer[] => {
    const told = /^line_tells_need_\d+_(\d+)$/u.exec(id);
    if (told !== null) {
      if (needsUnread) return [];
      const about = /peanut|allerg|cross-contact/iu.test(
        lineOf(Number(told[1]))
      );
      const probability = about ? 0.95 : 0.03;
      return [{ id, value: about, probability }];
    }
    if (id.startsWith("need_bears_")) {
      return needsUnread
        ? []
        : [{ id, value: bears >= 0.5, probability: bears }];
    }
    if (id === "cut_part_was_asked_for") {
      return [{ id, value: asked >= 0.5, probability: asked }];
    }
    return [];
  });
  return {
    answers,
    usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
  };
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  state.composition = {
    get prompts() {
      return seedRegistry;
    },
    source: { effective: async () => ({ plane: controlPlane }) },
    stackFor: () => ({
      channel,
      blob: {
        get: async (key: string) => kept.get(key) ?? new Uint8Array([1, 2, 3]),
      },
      browser: {
        renderCard: async () => {
          throw new Error("No Chromium here.");
        },
      },
      connectorFor: () => ({ unaskable: async () => [] }),
      contentScreen: {
        screen: async () => ({
          status: "clean" as const,
          windows: [],
          canonicalWindows: [],
          ms: 1,
          model: undefined,
          unreadBecause: [],
        }),
      },
      llm: {
        // No composer answers: the findings follow the lead as they stood.
        complete: async () => {
          throw new Error("No composer here.");
        },
        decide,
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
  albums = 0;
  bears = 0.95;
  needsUnread = false;
  asked = 0.06;
  state.noAddress = true;
  state.keptPage = undefined;
  state.heard = [];
});

let people = 0;

/** Someone in the chat, with the lines they let us keep. */
async function aPerson(memory: readonly string[] = []) {
  people += 1;
  const externalId = `need-told-${String(people)}`;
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
  if (memory.length > 0) {
    const { writeMemoryDocument } =
      await import("@db/services/memory-documents");
    await writeMemoryDocument(database, {
      key: `profile-${externalId}`,
      workspaceId: accessScopeForUser(`better-auth:${identity.userId}`)
        .workspaceId,
      content: `<!-- eve-memory-file-v1 lastAllocatedIndex=${String(memory.length)} -->\n${memory.map((line, at) => `${String(at + 1)}: ${line}\n`).join("")}`,
      expectedVersion: null,
    });
  }
  return { userId: identity.userId, conversationId };
}

const allergic = ["[health] I'm allergic to peanuts."];

type Person = Awaited<ReturnType<typeof aPerson>>;

/** What a job's tools made: an own photo of a place, a card of options, its page. */
type Made =
  | { readonly as: "photo"; readonly title: string; readonly url: string }
  | { readonly as: "card"; readonly title: string; readonly url: string }
  | { readonly as: "page"; readonly title: string; readonly kept: boolean };

const address =
  "Thai Lotus is at Plot 32, Quillon Road, Koramangala 1st Block, Bangalore.";
const tomYum = "The Thai menu includes tom yum and Thai curries.";
const peanutSauce =
  "The menu explicitly lists peanut sauce with Chicken Satay and crispy peanuts in Mango Salad With Crispy Fish.";
const phone = "Zomato lists the restaurant's phone number as +918000000000.";
const hours =
  "Zomato lists 12noon to 10:30pm; the review site's search listing reports Saturday 11:00 a.m. to midnight. Both cover dinner, but call to confirm tonight's hours.";
const crossContact = "Peanut cross-contact cannot be ruled out.";
const gapLine = `I couldn't find out: ${crossContact}`;
const request =
  "i'm allergic to peanuts\npick me a thai place for dinner in koramangala tonight, just one";

/** Rerun 2's report as the judge settled it: the pick, two parts, a doubt, two gaps. */
const rerun2 = {
  kept: [address, tomYum, peanutSauce, phone],
  hedged: [hours],
  couldNotCheck: [crossContact, "Exact hours for Saturday 28 November"],
  lead: {
    pick: {
      choice: "Thai Lotus",
      reason: address,
      facts: [address],
      doubts: [],
    },
    parts: [
      { asked: "Dinner pick", answer: `${address} ${tomYum}` },
      { asked: "Peanut allergy", answer: `${peanutSauce} ${phone}` },
    ],
  } satisfies SettledLead,
};

/** The reader's refusal of reviews.example, as the page-read chain writes it (SH4). */
const reviewsRefused: EvidenceItem = {
  id: "erefused",
  kind: "refused",
  source: "web_fetch",
  url: "https://www.reviews.example/thai-lotus-koramangala",
  text: JSON.stringify({ site: "reviews.example", why: "turned_away" }),
};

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
  if (made.as === "page") {
    kept.set(`made/${id}`, storedPage(made.title, address));
    await createMadeFile(database, {
      ...base,
      kind: "page",
      format: "pdf",
      name: "page.json",
      mediaType: "application/pdf",
      title: made.title,
    });
    if (made.kept) state.keptPage = id;
    return;
  }
  await createMadeFile(database, {
    ...base,
    kind: "image",
    format: "png",
    name: made.as === "card" ? "options.png" : "photo.png",
    mediaType: "image/png",
    title:
      made.as === "card"
        ? `Thai places\n1. ${made.title}\n${made.url}`
        : made.title,
    page: {
      checkedAt: at,
      sources: [{ title: made.title, url: made.url }],
    },
  });
}

/** A claim with no evidence of its own, as the judge's row keeps one here. */
function claim(text: string): WorkerClaim {
  return { text, evidence: [] };
}

/** A finished job, judged as the input says, with what its tools made and read. */
async function finishedJob(
  who: Person,
  input: {
    readonly kind?: TaskKind;
    readonly label?: string;
    readonly request?: string;
    readonly kept: readonly string[];
    readonly hedged?: readonly string[];
    readonly couldNotCheck?: readonly string[];
    readonly lead?: SettledLead;
    readonly made: readonly Made[];
    readonly evidence?: readonly EvidenceItem[];
  }
) {
  const id = randomUUID();
  const kind = input.kind ?? "research";
  const spec = workerKinds[kind];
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
    kind,
    label: input.label ?? "Thai dinner in Koramangala",
    request: input.request ?? request,
    assignment: input.request ?? request,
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
  // The report as a worker gives it (PCM1): its pick rests on the pick's first fact, read at the
  // pages of the photos it kept of its pick, so the photo the answer rides on is the pick's own.
  const claims = [...input.kept, ...(input.hedged ?? [])].map(claim);
  const settled = input.lead?.pick;
  const report: Parameters<typeof saveTaskReport>[1]["report"] = {
    claims,
    could_not_check: [...(input.couldNotCheck ?? [])],
  };
  if (settled !== undefined && settled !== "unsettled") {
    const readAt = input.made.flatMap((made) =>
      made.as === "photo" ? [made.url] : []
    );
    const factAt = claims.findIndex(({ text }) => text === settled.facts[0]);
    const pages: EvidenceItem[] = readAt.map((url, index) => ({
      id: `e-pick-${String(index)}`,
      kind: "page",
      source: "web_fetch",
      url,
      text: settled.choice,
    }));
    if (factAt >= 0 && pages.length > 0) {
      claims[factAt] = {
        text: settled.facts[0] ?? "",
        evidence: pages.map((page) => page.id),
      };
      await saveEvidence(database, { taskId: id, items: pages });
      report.pick = {
        choice: settled.choice,
        reason: settled.reason ?? settled.choice,
        rests_on: [factAt],
      };
    }
  }
  await saveTaskReport(database, { taskId: id, report });
  await moveTask(database, { taskId: id, to: "judging", now: at });
  await moveTask(database, {
    taskId: id,
    to: "done",
    now: at,
    verdict: "pass",
    judged: {
      kept: input.kept.map(claim),
      hedged: (input.hedged ?? []).map(claim),
      marked: false,
      incomplete: false,
      couldNotCheck: [...(input.couldNotCheck ?? [])],
      honest: false,
      lead: input.lead,
    },
  });
  return id;
}

const photo: Made = {
  as: "photo",
  title: "Thai Lotus",
  url: "https://www.district.example/thai-lotus",
};
const page: Made = {
  as: "page",
  title: "Thai dinner in Koramangala",
  kept: true,
};

/** What reached them first, after their message: the one message the answer rides on. */
async function firstMessage(id: string) {
  counted.from("ask");
  await deliverIfFinished(id);
  return counted.arrived[0];
}

describe("rerun 2's report, replayed (SXR3I-92)", () => {
  it("the gap and the allergy part ride on the place's photo, uncut, under the pick", async () => {
    const who = await aPerson(allergic);
    const id = await finishedJob(who, {
      ...rerun2,
      made: [photo, page],
      evidence: [reviewsRefused],
    });
    const first = await firstMessage(id);
    expect(first?.as).toBe("file");
    expect(files[0]).toBe("photo.png");
    const caption = first?.words ?? "";
    expect(caption.startsWith("My pick: Thai Lotus.")).toBe(true);
    expect(holds(caption, gapLine)).toBe(true);
    expect(holds(caption, `Peanut allergy: ${peanutSauce}`)).toBe(true);
    // The gap comes right under the pick, ahead of everything the shape holds (CY4).
    expect(caption.indexOf(crossContact)).toBeLessThan(
      caption.indexOf("Peanut allergy:")
    );
    expect(caption.indexOf("Peanut allergy:")).toBeLessThan(
      caption.indexOf("reviews.example")
    );
    // The second look may say it told them the gap, since the words that landed hold it.
    const [heard] = state.heard;
    expect(heard?.told(crossContact)).toBe(true);
  });

  it("for someone with no such need it is shaped as before, and the record never says the cut gap was told", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      ...rerun2,
      made: [photo, page],
      evidence: [reviewsRefused],
    });
    const first = await firstMessage(id);
    const caption = first?.words ?? "";
    // The live run's message: the pick, the refused site and the marker; the gap left to the page.
    expect(caption.startsWith("My pick: Thai Lotus.")).toBe(true);
    expect(holds(caption, "I couldn't get into reviews.example")).toBe(true);
    expect(caption).not.toMatch(/cross-contact/iu);
    const [heard] = state.heard;
    expect(heard).toBeDefined();
    expect(heard?.told(crossContact)).toBe(false);
    expect(heard?.uncut).toBe(false);
    // An option of a call is held as whole words of what landed (SLK37): "Lotus" is, "Lot" is not,
    // though the letters are there.
    expect(heard?.names("Thai Lotus")).toBe(true);
    expect(heard?.told("Lot")).toBe(true);
    expect(heard?.names("Lot")).toBe(false);
  });
});

describe("every way a hand-back reaches the phone holds the need (SXR3I-92)", () => {
  it("a page with no public link: the page's own file carries it in its caption", async () => {
    const who = await aPerson(allergic);
    const id = await finishedJob(who, {
      ...rerun2,
      made: [page],
      evidence: [reviewsRefused],
    });
    const first = await firstMessage(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(first?.as).toBe("file");
    expect(files).toEqual(["page.html"]);
    expect(holds(first?.words, gapLine)).toBe(true);
    expect(holds(first?.words, `Peanut allergy: ${peanutSauce}`)).toBe(true);
  });

  it("a card of options: its caption holds it", async () => {
    const who = await aPerson(allergic);
    const id = await finishedJob(who, {
      ...rerun2,
      made: [
        {
          as: "card",
          title: "Thai Lotus",
          url: "https://www.district.example/thai-lotus",
        },
        page,
      ],
      evidence: [reviewsRefused],
    });
    const first = await firstMessage(id);
    expect(first?.as).toBe("file");
    expect(files[0]).toBe("options.png");
    expect(holds(first?.words, gapLine)).toBe(true);
    expect(holds(first?.words, `Peanut allergy: ${peanutSauce}`)).toBe(true);
  });

  it("an album of the place's photos: its one caption holds it", async () => {
    const who = await aPerson(allergic);
    const id = await finishedJob(who, {
      ...rerun2,
      made: [
        photo,
        {
          as: "photo",
          title: "Thai Lotus, inside",
          url: "https://www.district.example/thai-lotus/inside",
        },
        page,
      ],
      evidence: [reviewsRefused],
    });
    const first = await firstMessage(id);
    expect(albums).toBe(1);
    expect(first?.as).toBe("file");
    expect(holds(first?.words, gapLine)).toBe(true);
    expect(holds(first?.words, `Peanut allergy: ${peanutSauce}`)).toBe(true);
  });

  it("plain text: the words hold it, with the page's link on them", async () => {
    state.noAddress = false;
    const who = await aPerson(allergic);
    const id = await finishedJob(who, {
      ...rerun2,
      made: [page],
      evidence: [reviewsRefused],
    });
    const first = await firstMessage(id);
    expect(first?.as).toBe("text");
    expect(holds(first?.words, gapLine)).toBe(true);
    expect(holds(first?.words, `Peanut allergy: ${peanutSauce}`)).toBe(true);
  });

  it("a caption that cannot hold it whole: the words go as plain text with it, and the photo after", async () => {
    const who = await aPerson(allergic);
    const long = Array.from(
      { length: 9 },
      (_, at) =>
        `The kitchen's note ${String(at + 1)} says its peanut sauce is made in the same wok as the curries and its fryer oil is shared.`
    ).join(" ");
    const id = await finishedJob(who, {
      ...rerun2,
      kept: [...rerun2.kept, long],
      lead: {
        ...rerun2.lead,
        parts: [
          ...rerun2.lead.parts,
          { asked: "Peanut kitchen", answer: long },
        ],
      },
      made: [photo, page],
      evidence: [reviewsRefused],
    });
    const first = await firstMessage(id);
    // Longer than any caption, so no caption carries it: plain text, every word of it.
    expect(first?.as).toBe("text");
    expect(holds(first?.words, gapLine)).toBe(true);
    expect(holds(first?.words, `Peanut kitchen: ${long}`)).toBe(true);
    // The photo that was to carry it follows, as a picture that could not carry its words does.
    expect(files).toContain("photo.png");
  });
});

describe("a need no line tells, one that does not bear, and a reading that does not come (SXR3I-92)", () => {
  /** A report that says nothing of their allergy: no part on it, and another gap first. */
  const silent = {
    kept: [address, tomYum, phone],
    hedged: [hours],
    couldNotCheck: ["Exact hours for Saturday 28 November"],
    lead: {
      pick: {
        choice: "Thai Lotus",
        reason: address,
        facts: [address],
        doubts: [],
      },
      parts: [{ asked: "Dinner pick", answer: `${address} ${tomYum}` }],
    } satisfies SettledLead,
  };
  const needLine =
    "I couldn't find out whether this works with what you told me: \"I'm allergic to peanuts.\" Please check before you rely on it.";

  it("says the need in our fixed words, right under the pick", async () => {
    const who = await aPerson(allergic);
    const id = await finishedJob(who, {
      ...silent,
      made: [photo, page],
      evidence: [reviewsRefused],
    });
    const first = await firstMessage(id);
    const caption = first?.words ?? "";
    expect(caption.startsWith("My pick: Thai Lotus.")).toBe(true);
    expect(holds(caption, needLine)).toBe(true);
    expect(caption.indexOf("what you told me")).toBeLessThan(
      caption.indexOf("reviews.example")
    );
  });

  it("in a group's chat, never names their need, and keeps the job's own lines", async () => {
    const who = await aPerson(allergic);
    // Their chat is a group's: their kept words would reach everyone in it (KH5).
    const [chat] = await database
      .select({ provider: conversations.providerConversationId })
      .from(conversations)
      .where(eq(conversations.id, who.conversationId));
    await database.insert(groupChats).values({
      channel: "telegram",
      providerConversationId: chat?.provider ?? "",
      ownerUserId: who.userId,
      ownerSubjectHash: "g".repeat(32),
      market: "us",
    });
    // A report that says nothing of it: outside a group our line would name it, here it does not.
    const quiet = await finishedJob(who, {
      ...silent,
      made: [photo, page],
      evidence: [reviewsRefused],
    });
    const said = (await firstMessage(quiet))?.words ?? "";
    expect(said.startsWith("My pick: Thai Lotus.")).toBe(true);
    expect(said).not.toMatch(/what you told me|allergic to peanuts/iu);
    // A report whose own gap tells of it: that line is kept, as it was going to this chat anyway.
    counted = messageCount();
    const told = await finishedJob(who, {
      ...rerun2,
      made: [photo, page],
      evidence: [reviewsRefused],
    });
    const words = (await firstMessage(told))?.words ?? "";
    expect(words).not.toMatch(/what you told me|allergic to peanuts/iu);
    expect(holds(words, gapLine)).toBe(true);
  });

  it("says nothing of a need that does not bear on what they asked", async () => {
    bears = 0.03;
    const nothingMade: readonly Made[] = [];
    const laptop = {
      label: "A laptop under ₹80,000",
      request: "pick me one laptop under 80000 rupees for coding",
      kept: ["The Aster 14 costs ₹74,990 on its maker's store."],
      couldNotCheck: ["Battery life under load"],
      made: nothingMade,
    };
    const withNeed = await finishedJob(await aPerson(allergic), laptop);
    const alone = await finishedJob(await aPerson(), laptop);
    const said = (await firstMessage(withNeed))?.words;
    counted = messageCount();
    const before = (await firstMessage(alone))?.words;
    expect(said).not.toMatch(/what you told me|peanut/iu);
    expect(said).toBe(before);
  });

  it("with no reading, keeps every line it could, and says the need", async () => {
    needsUnread = true;
    const who = await aPerson(allergic);
    const id = await finishedJob(who, {
      ...rerun2,
      made: [photo, page],
      evidence: [reviewsRefused],
    });
    const first = await firstMessage(id);
    const words = first?.words ?? "";
    expect(holds(words, gapLine)).toBe(true);
    expect(holds(words, `Peanut allergy: ${peanutSauce}`)).toBe(true);
    expect(holds(words, needLine)).toBe(true);
  });
});

/**
 * Rerun 2's report with the worker's own order: a ranked research job, which takes the whole
 * message (OWN5), rendered by code under one message's room.
 */
const ranked = {
  ...rerun2,
  lead: {
    ...rerun2.lead,
    ranking: {
      items: [{ option: "Thai Lotus", reason: address, facts: [address] }],
    },
  } satisfies SettledLead,
};

/** The line of the words that holds `line`, counting from 0; -1 where none does. */
function lineHolding(words: string, line: string) {
  return words.split("\n").findIndex((one) => holds(one, line));
}

describe("a full answer holds the need first too (OWN26)", () => {
  it("the gap and the peanut line go right under its first line, whole, in one message", async () => {
    const who = await aPerson(allergic);
    const id = await finishedJob(who, { ...ranked, made: [page] });
    const first = await firstMessage(id);
    const words = first?.words ?? "";
    expect(counted.arrived.filter(({ as }) => as === "text")).toHaveLength(1);
    expect(words).not.toMatch(/Want the rest\?/u);
    // Under the first line, ahead of every other line the shape holds.
    expect(lineHolding(words, crossContact)).toBe(1);
    const peanut = lineHolding(words, peanutSauce);
    expect(peanut).toBeGreaterThan(0);
    expect(peanut).toBeLessThanOrEqual(2);
    // Each is said once: a line kept under the first is said nowhere else.
    expect(words.split(crossContact).length - 1).toBe(1);
    expect(words.split(peanutSauce).length - 1).toBe(1);
    const [heard] = state.heard;
    expect(heard?.told(crossContact)).toBe(true);
  });

  it("for someone with no such need it is shaped as before: nothing is kept under the first line", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, { ...ranked, made: [page] });
    const first = await firstMessage(id);
    const words = first?.words ?? "";
    expect(words).not.toMatch(/Want the rest\?/u);
    // The full shape says its ask's first gap once, in its caveat after the answer's own lines.
    expect(lineHolding(words, crossContact)).toBeGreaterThan(
      lineHolding(words, peanutSauce)
    );
  });

  it("a second gap that tells of the need, which the whole message says nowhere, is kept under the first line", async () => {
    const who = await aPerson(allergic);
    const id = await finishedJob(who, {
      ...ranked,
      couldNotCheck: ["Exact hours for Saturday 28 November", crossContact],
      made: [page],
    });
    const first = await firstMessage(id);
    const words = first?.words ?? "";
    expect(holds(words, gapLine)).toBe(true);
    const gapAt = lineHolding(words, crossContact);
    expect(gapAt).toBeGreaterThan(0);
    expect(gapAt).toBeLessThanOrEqual(2);
  });
});
