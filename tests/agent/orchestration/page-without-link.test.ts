/**
 * A job's page where no link of it would open still reaches them, in one message (V333-5, PR9 under
 * one reply), on real SQL (PGlite with the tree's schema), the real fan-in, result delivery and
 * senders, to a fake channel that counts each separate message a person sees
 * (`tests/helpers/outbound-count.ts`). CBK5 put a research answer's page on its words as a link;
 * where none would open (no address a phone can reach) or the link could not be had, the words
 * went alone and the page never went at all. Now the page goes as its own file, an HTML page a
 * phone opens by itself, carrying the words as its caption; where a card carries the words, the
 * page follows them as before. No Chromium here, as in a development run. Made-up jobs and places.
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
import type { ConversationPolicy, ConversationRef } from "@core/ports/channel";
import { channelIdentities } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import type * as files from "@db/services/files";
import { createMadeFile, unsentFilesOfTasks } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, saveTaskReport } from "@db/services/tasks";
import type * as origin from "@shared/environment/origin";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { messageCount } from "@tests/helpers/outbound-count";
import type { MessageCount } from "@tests/helpers/outbound-count";

interface State {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
  /** No address a phone can open, as on a development run with no tunnel (LK1). */
  noAddress: boolean;
  /** The page's link cannot be had: its renewal fails. */
  linkFails: boolean;
}

const state = vi.hoisted((): State => ({ noAddress: true, linkFails: false }));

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
      state.noAddress ? undefined : real.publicFilesOrigin(),
  };
});
vi.mock("@db/services/files", async (importOriginal) => {
  const real = await importOriginal<typeof files>();
  return {
    ...real,
    renewMadeFileLink: async (
      ...args: Parameters<typeof real.renewMadeFileLink>
    ) => {
      if (state.linkFails) throw new Error("The link store is down.");
      return real.renewMadeFileLink(...args);
    },
  };
});

const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const client = new PGlite();
const database = drizzle(client);

let counted: MessageCount = messageCount();
let sentFiles: string[] = [];
let captions: string[] = [];
/** Each HTML file's words, as a phone would open it. */
let pages: string[] = [];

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
    file: { readonly name: string; readonly bytes: Uint8Array },
    options: { readonly caption?: string | undefined }
  ) => {
    counted.one("file", options.caption ?? "");
    sentFiles.push(file.name);
    captions.push(options.caption ?? "");
    if (file.name.endsWith(".html")) {
      pages.push(new TextDecoder().decode(file.bytes));
    }
    return { mode: "native" as const, id: file.name };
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

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  state.composition = {
    source: { effective: async () => ({ plane: controlPlane }) },
    stackFor: () => ({
      channel,
      blob: {
        get: async (key: string) => kept.get(key) ?? new Uint8Array([1, 2, 3]),
      },
      // No Chromium here, as on a development run: nothing of ours can draw a page.
      browser: {
        renderCard: async () => {
          throw new Error("No Chromium here.");
        },
      },
      connectorFor: () => ({ unaskable: async () => [] }),
      llm: {
        complete: async () => {
          throw new Error("No composer here.");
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
  sentFiles = [];
  captions = [];
  pages = [];
  state.noAddress = true;
  state.linkFails = false;
});

let people = 0;

async function aPerson() {
  people += 1;
  const externalId = `page-file-${String(people)}`;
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

/** A finished job whose findings stood, with its page kept, and a card of options where asked. */
async function finishedJob(
  who: Person,
  input: {
    readonly kind: TaskKind;
    readonly label: string;
    readonly request: string;
    readonly claims: readonly string[];
    readonly card?: boolean;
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
    channel: "telegram",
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
  const base = {
    conversationId: who.conversationId,
    userId: who.userId,
    market: "us",
    taskId: id,
    bytes: 3,
    expiresAt: new Date(at + 86_400_000),
  };
  if (input.card === true) {
    const cardId = randomUUID();
    await createMadeFile(database, {
      ...base,
      id: cardId,
      blobKey: `made/${cardId}`,
      kind: "image",
      format: "png",
      name: "options.png",
      mediaType: "image/png",
      title: "Two stays\n1. Casa Palmeira\nhttps://casapalmeira.example/rooms",
      page: {
        checkedAt: at,
        sources: [
          {
            title: "Casa Palmeira",
            url: "https://casapalmeira.example/rooms",
          },
        ],
      },
    });
  }
  const pageId = randomUUID();
  kept.set(`made/${pageId}`, storedPage(input.label, input.claims[0] ?? ""));
  await createMadeFile(database, {
    ...base,
    id: pageId,
    blobKey: `made/${pageId}`,
    kind: "page",
    format: "pdf",
    name: "page.json",
    mediaType: "application/pdf",
    title: input.label,
  });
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
    verdict: "pass",
    judged: {
      kept: claims,
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [],
      honest: false,
    },
  });
  return id;
}

const fees = {
  kind: "research",
  label: "Two banks' fees",
  request: "research alpha.example and beta.example and compare fees",
  claims: [
    "Alpha Bank pays 4.1% on savings.",
    "Beta Bank charges no monthly fee.",
  ],
} as const;

describe("a research answer's page where no link would open (V333-5)", () => {
  it("goes as its own file, the words its caption: one message, and the page is sent", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, fees);
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.as).toBe("file");
    expect(sentFiles).toEqual(["page.html"]);
    expect(captions[0]).toContain("4.1%");
    expect(captions[0]).not.toMatch(/\/files\//u);
    expect(pages[0]).toContain("Alpha Bank pays 4.1% on savings.");
    await expect(unsentFilesOfTasks(database, [id])).resolves.toEqual([]);
  });

  it("where the page's link cannot be had, the same: its file carries the words", async () => {
    state.noAddress = false;
    state.linkFails = true;
    const who = await aPerson();
    const id = await finishedJob(who, fees);
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(sentFiles).toEqual(["page.html"]);
    expect(captions[0]).toContain("4.1%");
    await expect(unsentFilesOfTasks(database, [id])).resolves.toEqual([]);
  });

  it("a code job's page with no link: its own file carries the words too", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "code",
      label: "How I got this: Fuel spend",
      request: "How much did I spend on fuel?",
      claims: ["Fuel came to 212.40 in October."],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(sentFiles).toEqual(["page.html"]);
    expect(captions[0]).toContain("212.40");
    await expect(unsentFilesOfTasks(database, [id])).resolves.toEqual([]);
  });

  it("where a card carries the words, the page still goes after them, once, never left unsent", async () => {
    const who = await aPerson();
    const id = await finishedJob(who, {
      kind: "research",
      label: "Weekend in Goa",
      request: "plan a weekend in Goa for 2 people, budget 20k",
      claims: ["Casa Palmeira has a room for two at 6,000 a night."],
      card: true,
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(sentFiles).toEqual(["options.png", "page.html"]);
    expect(captions[0]).toContain("6,000");
    await expect(unsentFilesOfTasks(database, [id])).resolves.toEqual([]);
  });

  it("where a link would open, it rides on the words as before, and no file goes", async () => {
    state.noAddress = false;
    const who = await aPerson();
    const id = await finishedJob(who, fees);
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.as).toBe("text");
    expect(sentFiles).toEqual([]);
  });
});
