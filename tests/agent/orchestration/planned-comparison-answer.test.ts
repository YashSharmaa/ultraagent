/**
 * A planned comparison's answer, on real SQL through each option's worker's real hand-back, the real
 * outcome and the real fan-in (decisions SXSY2-2, SXSY2-7, SXSY2-8): the judge stood in for at its
 * boundary, as it asks a model, and the decision layer's pick scripted. Each option's rows are
 * settled as its worker ends; once all three have, the page and the message lead with the pick
 * across them with the stood facts that are its reason, and with no table, since Otter's worker
 * found nothing any item asks and a comparison with one side empty is not one (PBU6). The acceptance run's research (06, 2026-11-26) had one
 * table of two of the three products and "My pick: Fireflies Pro." with nothing after it. The
 * options are the run's; every fact, figure and page is made up.
 */
import { piecesText } from "@core/orchestration/job-words";
import { framedFromModel } from "@core/control-plane/registry/framed";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seedPrompts, seedRegistry } from "@tests/helpers/prompts";
import * as Database from "@db";
import { decideOutcome } from "@core/judge/verdict";
import type { ClaimJudgment } from "@core/judge/verdict";
import { workerKinds } from "@core/orchestration/kinds";
import type { WorkerClaim, WorkerReport } from "@core/orchestration/report";
import type { ResearchGrid } from "@core/research/grid/plan";
import { backgroundTasks } from "@db/schema/tasks";
import type { JudgedResult } from "@db/schema/tasks";
import { createMadeFile } from "@db/services/files";
import type * as Results from "@agent/lib/documents/results";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  keepGridLead,
  moveTask,
  saveEvidence,
  saveTaskReport,
  workersOfTask,
} from "@db/services/tasks";
import { eq } from "drizzle-orm";
import { jobLeadLines, leadOfJob } from "@core/orchestration/pick";
import { researchPageRequest } from "@core/pages/research";
import { leadWordsOf } from "@agent/lib/pages/research";
import controlPlane from "@config/control-plane";
import { refusalRecord } from "@core/commerce/refused-stores";
import { framedFromPerson } from "@core/control-plane/registry/framed";
import { storedOf } from "@core/control-plane/registry/pieces";
import { productChance } from "@tests/helpers/careful-reader";

type ResultsModule = typeof Results;

interface Heard {
  readonly results: string[];
  readonly pageFrom: (readonly (JudgedResult | null)[])[];
  /** The leads on the job's rows each time what is still to go was read: the photo filter's (JN1). */
  readonly photoLeads: (readonly (JudgedResult["lead"] | undefined)[])[];
  /**
   * Where set, what is still to go is read by the real photo filter (`stillToGo`, `pickTieOf`), and
   * the own photos it lets go are kept here by title, each time it is read.
   */
  photosGo?: string[][];
  readonly picks: string[][];
  /** The options the pick was offered, each time it was asked. */
  readonly options: string[][];
  /** The facts the condition question offered, each time it was asked (DDD5). */
  readonly conditions: string[][];
  /** How the decision layer reads the pick: which option, and what it turns on (DDD5, DDD6). */
  reading: { pick: string; holdsOn: string };
  /** What `prepareResultFile` keeps, where a test sets it: else the page alone. */
  prepared?: object | undefined;
}
const out = vi.hoisted((): Heard => ({
  results: [],
  pageFrom: [],
  photoLeads: [],
  picks: [],
  options: [],
  conditions: [],
  reading: { pick: "option_1", holdsOn: "outright" },
}));

vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: { text: string }) => {
    out.results.push(input.text);
    return { outcome: "sent" };
  },
}));
// Every claim of these stands, and coverage is whole: what is kept is the outcome's own.
vi.mock("@agent/lib/orchestration/judge", () => ({
  judgeResult: async (input: { readonly claims: readonly WorkerClaim[] }) => {
    const judgments = input.claims.map((claim): ClaimJudgment => ({
      claim,
      state: "supported",
    }));
    return decideOutcome({
      prompts: undefined,
      judgments,
      coverage: "complete",
      mayRetry: false,
    });
  },
}));
async function photoLeadsOf(root: { readonly id: string }) {
  const { db } = await import("@db");
  const rows = await workersOfTask(db, root.id);
  out.photoLeads.push(rows.map((row) => row.judged?.lead));
  if (out.photosGo === undefined) return;
  // The real filter, as the card's carrier and the pictures after the words read it (`shownPicture`,
  // `picturesToGo`): what of the job's own photos it lets go, by title.
  const real = await vi.importActual<ResultsModule>(
    "@agent/lib/documents/results"
  );
  // SAFETY: the fan-in hands each read the root row it read; the filter reads its id and kind.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The root as the fan-in read it.
  const going = await real.stillToGo(root as never);
  out.photosGo.push(going.map(({ title }) => title));
}
vi.mock("@agent/lib/documents/results", () => ({
  prepareResultFile: async (
    _root: { readonly id: string },
    workers: readonly { judged: JudgedResult | null }[]
  ) => {
    out.pageFrom.push(workers.map(({ judged }) => judged));
    return out.prepared ?? { row: { kind: "page" } };
  },
  pageOnWords: async () => undefined,
  pageRidesOnFile: async () => false,
  // Each read of what is still to go runs the photo filter (`pickTieOf`), which reads the job's
  // workers off the database as it is called: what it would read is kept (JN1).
  resultFileCarrier: async (root: { readonly id: string }) => {
    await photoLeadsOf(root);
    return undefined;
  },
  picturesToGo: async (root: { readonly id: string }) => {
    await photoLeadsOf(root);
    return false;
  },
  stillToGo: async (root: { readonly id: string }) => {
    await photoLeadsOf(root);
    return [];
  },
  previewOfJob: async () => ({ listed: [], main: undefined }),
  resultFileLine: () => undefined,
  sendResultFiles: async () => undefined,
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({
        blob: { get: async () => undefined },
        // The content screen at the port reads every word clean: the rows' and the facts' words
        // go to the decision layer (sb-fix-3).
        contentScreen: {
          screen: async () => ({
            status: "clean",
            windows: [],
            canonicalWindows: [],
            ms: 1,
            model: undefined,
            unreadBecause: [],
          }),
        },
        llm: {
          complete: async () => ({ text: "" }),
          // The pick across options, and the item it turned on: Granola, on its integrations.
          decide: async (request: {
            readonly questions: readonly {
              readonly id: string;
              readonly options?: readonly { readonly value: string }[];
            }[];
            readonly input: readonly {
              readonly content: readonly { readonly text: string }[];
            }[];
          }) => {
            // The rows' and the facts' questions, as a careful reader answers them (sb-fix-3).
            const shown = request.input
              .flatMap((message) => message.content.map(({ text }) => text))
              .join("\n");
            const careful = request.questions.flatMap(({ id }) => {
              const chance = productChance(id, shown);
              return chance === undefined ? [] : [{ id, probability: chance }];
            });
            if (careful.length > 0) return { answers: careful };
            const ids = request.questions.map(({ id }) => id);
            out.picks.push(ids);
            const offered = request.questions.find(({ id }) => id === "pick");
            if (offered?.options !== undefined) {
              out.options.push(offered.options.map(({ value }) => value));
            }
            const held = request.questions.find(({ id }) => id === "holds_on");
            if (held?.options !== undefined) {
              out.conditions.push(held.options.map(({ value }) => value));
            }
            const { pick, holdsOn } = out.reading;
            return {
              answers: [
                {
                  id: "pick",
                  value: pick,
                  probability: 0.81,
                  options: { [pick]: 0.81 },
                },
                { id: "turns_on", value: "item_2", probability: 0.7 },
                {
                  id: "holds_on",
                  value: holdsOn,
                  probability: 0.78,
                  options: { [holdsOn]: 0.78 },
                },
              ].filter(({ id }) => ids.includes(id)),
            };
          },
        },
      }),
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { concludeWorker } = await import("@agent/lib/orchestration/outcome");
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");
const { partBriefs } = await import("@agent/lib/research/comparison");

/** Each option's brief as its worker reads it: the pieces worded from the deployed seeds (PRG297). */
const briefsOf = (grid: Parameters<typeof partBriefs>[0], assignment: string) =>
  partBriefs(grid, [
    { framed: framedFromModel(assignment), read: "start_task" },
  ]).map((brief) => piecesText(seedPrompts, brief));

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});

const ask =
  "compare Granola, Otter and Fireflies for a 10-person startup: pricing per seat, and integrations with Slack and HubSpot. Give me a clear recommendation.";
const grid: ResearchGrid = {
  options: ["Granola", "Otter", "Fireflies"],
  items: [
    { name: "Pricing per seat", columns: [] },
    { name: "Integrations", columns: ["Slack", "HubSpot"] },
  ],
};

/** Each option's pages and its report, as its worker hands them back. */
const handed: readonly {
  readonly pages: readonly (readonly [string, string])[];
  readonly report: WorkerReport;
}[] = [
  {
    pages: [
      ["g-price", "Granola Business: $14 per user per month."],
      ["g-apps", "Granola connects to Slack and HubSpot on Business."],
    ],
    report: {
      claims: [
        {
          text: "Granola Business costs $14 per user per month.",
          evidence: ["g-price"],
        },
        {
          text: "Granola connects to Slack and HubSpot on Business.",
          evidence: ["g-apps"],
        },
      ],
      could_not_check: [],
      grid: [
        { item: 1, cells: ["$14 a user a month"], rests_on: [0] },
        { item: 2, cells: ["Yes", "Yes, on Business"], rests_on: [1] },
      ],
    },
  },
  // Otter's worker read its pages and found nothing either item asks.
  {
    pages: [["o-home", "Otter writes meeting notes."]],
    report: {
      claims: [{ text: "Otter writes meeting notes.", evidence: ["o-home"] }],
      could_not_check: ["Otter's price per seat", "Otter's HubSpot sync"],
    },
  },
  {
    pages: [["f-price", "Fireflies Pro: $10 per seat a month, billed yearly."]],
    report: {
      claims: [
        {
          text: "Fireflies Pro costs $10 per seat a month, billed yearly.",
          evidence: ["f-price"],
        },
      ],
      could_not_check: [],
      grid: [{ item: 1, cells: ["$10 a seat a month"], rests_on: [0] }],
    },
  },
];

/** An option's own photo, as `show_photo` keeps it: the page it was read from and the page's name. */
interface OwnPhoto {
  readonly title: string;
  readonly url: string;
}

/** The three options' workers end, one after another, on real SQL: what the person is then told. */
async function runComparison(
  name: string,
  setup: {
    readonly grid: ResearchGrid;
    readonly handed: typeof handed;
    readonly photos?: readonly OwnPhoto[];
    /** Each part's pages it could not read, as `web_fetch` writes them down (SH4). */
    readonly refused?: readonly (readonly string[])[];
  } = { grid, handed }
) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `planned-answer-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `planned-answer-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-planned-answer-${name}`,
    userId: identity.userId,
    market: "dev",
  });
  const spec = workerKinds.research;
  const rootId = randomUUID();
  const shared = {
    rootId,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: "turn-planned-answer",
    kind: "research",
    label: "Notetaker deep dive",
    request: ask,
    // Their own words, as a job of theirs keeps them (sb-fix-3: what the figure checks read).
    asked: storedOf([{ framed: framedFromPerson(ask) }]),
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
  };
  await database.insert(backgroundTasks).values({
    ...shared,
    id: rootId,
    assignment: "Compare the three notetakers.",
    status: "running",
    budgetMicros: 0,
    traceId: randomUUID().replaceAll("-", ""),
  });
  const briefs = briefsOf(setup.grid, "Compare the three notetakers.");
  const parts = briefs.map(() => randomUUID());
  /* oxlint-disable eslint/no-await-in-loop -- Each part's row, then each worker's end, in order. */
  for (const [at, id] of parts.entries()) {
    await database.insert(backgroundTasks).values({
      ...shared,
      id,
      parentId: rootId,
      assignment: briefs[at] ?? "",
      budgetMicros: 300_000,
      traceId: randomUUID().replaceAll("-", ""),
    });
  }
  for (const photo of setup.photos ?? []) {
    const id = randomUUID();
    await createMadeFile(database, {
      id,
      conversationId,
      userId: identity.userId,
      market: "dev",
      // Kept under the job's root, as `show_photo` keeps a worker's (`deliverPicture`).
      taskId: rootId,
      kind: "image",
      format: "png",
      name: "photo.png",
      mediaType: "image/png",
      title: photo.title,
      bytes: 3,
      blobKey: `made/${id}`,
      expiresAt: new Date(Date.now() + 86_400_000),
      page: {
        checkedAt: Date.now(),
        sources: [{ title: photo.title, url: photo.url }],
      },
    });
  }
  for (const [at, id] of parts.entries()) {
    const { pages, report } = setup.handed[at] ?? {
      pages: [],
      report: { claims: [], could_not_check: [] },
    };
    await saveEvidence(database, {
      taskId: id,
      items: [
        ...pages.map(([page, text]) => ({
          id: page,
          kind: "page" as const,
          source: "web_fetch",
          url: `https://${page}.example/`,
          text,
        })),
        ...(setup.refused?.[at] ?? []).map((url, n) => {
          const record = refusalRecord(url, "turned_away");
          if (record === undefined) throw new Error("No record.");
          return {
            id: `refused-${String(at)}-${String(n)}`,
            kind: "refused" as const,
            source: "web_fetch",
            url: record.url,
            text: record.text,
          };
        }),
      ],
    });
    await moveTask(database, { taskId: id, to: "running", now: Date.now() });
    await saveTaskReport(database, { taskId: id, report });
    await concludeWorker(id, { canContinue: false });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return {
    rootId,
    said: out.results.at(-1) ?? "",
    judged: out.pageFrom.at(-1) ?? [],
  };
}

describe("a planned comparison's answer (SXSY2-7, SXSY2-8)", () => {
  it("leads the page and the message with the pick and its reason, with no table where Otter has no cell (PBU6)", async () => {
    out.reading = { pick: "option_1", holdsOn: "outright" };
    await runComparison("plain");
    // One pick asked, across the options, and the item it turned on.
    expect(out.picks.filter((ids) => ids.includes("pick"))).toEqual([
      ["pick", "turns_on", "holds_on"],
    ]);
    // What it turns on is asked of every stood fact by its number, or that it holds outright (DDD5).
    expect(out.conditions.at(-1)).toEqual([
      "outright",
      "fact_1",
      "fact_2",
      "fact_3",
      "fact_4",
    ]);
    const judged = out.pageFrom.at(-1) ?? [];
    // Otter gave no rows, and its stood fact that names it is kept as why it could be picked, so
    // it is offered to the pick beside the others (SXSY2-14).
    const otter = judged.find((result) => result?.grid?.part === 1);
    expect(otter?.gridRows).toBe(undefined);
    expect(otter?.gridReason).toBe("Otter writes meeting notes.");
    expect(out.options.at(-1)).toEqual([
      "option_1",
      "option_2",
      "option_3",
      "none",
    ]);
    const leads = judged.flatMap((result) =>
      result?.lead ? [result.lead] : []
    );
    expect(leads).toHaveLength(1);
    const [lead] = leads;
    expect(lead?.pick).toMatchObject({
      choice: "Granola",
      reason: "Granola connects to Slack and HubSpot on Business.",
    });
    // Otter has no cell in any table, so no table is drawn: a comparison with one side empty is
    // not one, and the pick with its reason and the findings stand on their own (PBU6).
    expect(lead?.table).toBe(undefined);
    expect(lead?.moreTables).toBe(undefined);
    const said = out.results.at(-1) ?? "";
    expect(said.split("\n")[0]).toBe(
      "My pick: Granola. Granola connects to Slack and HubSpot on Business."
    );
    expect(said).not.toMatch(/^My pick: [^.]+\.$/mu);
    // With lane X's composer merged in (SXB3), the message says the lead's own lines and then
    // sentences, and the tables stay on the page and in the file: no row goes as a fragment.
    expect(said).not.toMatch(/ · |^• /mu);
  }, 30_000);

  it("says a pick that holds only under a condition with it, the stood fact in its own words (DDD5)", async () => {
    out.reading = { pick: "option_3", holdsOn: "fact_2" };
    const { said, judged } = await runComparison("conditional");
    const [lead] = judged.flatMap((result) =>
      result?.lead ? [result.lead] : []
    );
    expect(lead?.pick).toMatchObject({
      choice: "Fireflies",
      condition: "Granola connects to Slack and HubSpot on Business.",
    });
    expect(said.split("\n")[0]).toBe(
      "My pick: Fireflies. Fireflies Pro costs $10 per seat a month, billed yearly. It turns on this: Granola connects to Slack and HubSpot on Business."
    );
    // Never "I haven't named a pick" beside a pick the facts back under a condition.
    expect(said).not.toContain("I haven't named a pick");
  }, 30_000);

  it("says plainly that it can't call it where nothing read backs one option over another (DDD6)", async () => {
    out.reading = { pick: "none", holdsOn: "outright" };
    const { said, judged } = await runComparison("no-call");
    const [lead] = judged.flatMap((result) =>
      result?.lead ? [result.lead] : []
    );
    expect(lead?.pick).toBe("unsettled");
    expect(said.split("\n")[0]).toBe(
      "I can't call this one from what I could read."
    );
  }, 30_000);

  it("keeps the pick across options on the job's rows, so the photo filter and every later read take the same one (JN1)", async () => {
    // Fireflies, the third option, so a read of each option's own lead could not stumble on it.
    out.reading = { pick: "option_3", holdsOn: "outright" };
    out.photoLeads.length = 0;
    const { rootId, said, judged } = await runComparison("kept-lead");
    expect(said.split("\n")[0]).toMatch(/^My pick: Fireflies\./u);
    const [shown] = judged.flatMap((result) =>
      result?.lead ? [result.lead] : []
    );
    // What the photo filter (`pickTieOf`) read as the result went: the workers off the database,
    // one lead on them, the same pick the words said.
    expect(out.photoLeads.length).toBeGreaterThan(0);
    for (const leads of out.photoLeads) {
      expect(leads.filter((lead) => lead !== undefined)).toHaveLength(1);
      expect(leadOfJob(leads)?.pick).toEqual(shown?.pick);
    }
    expect(leadOfJob(out.photoLeads.at(-1) ?? [])?.pick).toMatchObject({
      choice: "Fireflies",
    });
    // Once said, the words go off the rows, as they always did (`markTaskDelivered`).
    const rows = await workersOfTask(database, rootId);
    expect(rows.every((row) => row.judged === null)).toBe(true);
    await deliverIfFinished(rootId);
  }, 30_000);

  it("takes a lead kept on the rows as it is, and never asks the pick again (JN1)", async () => {
    const { withGridLead } = await import("@agent/lib/research/comparison");
    const asked = out.picks.length;
    const kept = {
      kept: [],
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [],
      honest: false,
      grid: { ...grid, part: 0 },
      lead: { pick: "unsettled" as const },
      gridLed: true,
    };
    const rows = [
      { kind: "research", judged: kept },
      { kind: "research", judged: { ...kept, grid: { ...grid, part: 1 } } },
      { kind: "research", judged: { ...kept, grid: { ...grid, part: 2 } } },
    ];
    const root = { kind: "research", request: ask };
    // SAFETY: only the fields the comparison's lead reads are set.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Partial rows for a lead.
    const again = await withGridLead(root as never, rows as never);
    expect(again).toBe(rows);
    expect(out.picks).toHaveLength(asked);
  }, 30_000);

  it("lets only the pick's own photo go, the second option, where the other option's worker ranked its own first (JN1)", async () => {
    // A hotel ask by the grid's road: each option's worker kept its own hotel's photo,
    // and the Kai's worker picked its own hotel. The pick across them is the Tidewell, the second.
    const hotels: ResearchGrid = {
      options: ["Kai Lumiera Resort & Spa, Goa", "Goa Tidewell Resort & Spa"],
      items: [{ name: "Price a night", columns: [] }],
    };
    out.reading = { pick: "option_2", holdsOn: "outright" };
    out.photosGo = [];
    try {
      const { said } = await runComparison("hotel-photos", {
        grid: hotels,
        handed: [
          {
            pages: [["kai", "Kai Lumiera Resort & Spa, Goa: ₹32,000 a night."]],
            report: {
              claims: [
                {
                  text: "Kai Lumiera Resort & Spa, Goa costs ₹32,000 a night.",
                  evidence: ["kai"],
                },
              ],
              could_not_check: [],
              grid: [{ item: 1, cells: ["₹32,000"], rests_on: [0] }],
              pick: {
                choice: "Kai Lumiera Resort & Spa, Goa",
                reason: "It is the one I read.",
                rests_on: [0],
              },
            },
          },
          {
            pages: [
              ["tidewell", "Goa Tidewell Resort & Spa: ₹18,000 a night."],
            ],
            report: {
              claims: [
                {
                  text: "Goa Tidewell Resort & Spa costs ₹18,000 a night.",
                  evidence: ["tidewell"],
                },
              ],
              could_not_check: [],
              grid: [{ item: 1, cells: ["₹18,000"], rests_on: [0] }],
            },
          },
        ],
        photos: [
          {
            title: "Kai Lumiera Resort & Spa, Goa",
            url: "https://kai.example/",
          },
          {
            title: "Goa Tidewell Resort & Spa",
            url: "https://tidewell.example/",
          },
        ],
      });
      expect(said.split("\n")[0]).toMatch(
        /^My pick: Goa Tidewell Resort & Spa\./u
      );
      // Every read of what is still to go, the photo that carries the words among them, lets the
      // Tidewell's photo go and holds the Kai's: the pick the words said, never its worker's own.
      expect(out.photosGo.length).toBeGreaterThan(0);
      for (const going of out.photosGo) {
        expect(going).toEqual(["Goa Tidewell Resort & Spa"]);
      }
    } finally {
      delete out.photosGo;
    }
  }, 30_000);

  it("keeps no lead where the carrier's row holds no judged result, and takes no other lead off (JN1)", async () => {
    // A finished comparison's rows, the words cleared off them as they went; one worker's judged
    // result put back with its own lead, as the database would hold it mid-delivery.
    out.reading = { pick: "option_1", holdsOn: "outright" };
    const { rootId } = await runComparison("no-carrier");
    const [first, second] = await workersOfTask(database, rootId);
    if (first === undefined || second === undefined)
      throw new Error("No rows.");
    const own = {
      kept: [],
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [],
      honest: false,
      lead: { pick: "unsettled" as const },
    };
    await database
      .update(backgroundTasks)
      .set({ judged: own })
      .where(eq(backgroundTasks.id, second.id));
    await expect(
      keepGridLead(database, {
        rootId,
        carrierId: first.id,
        otherIds: [second.id],
        lead: { pick: "unsettled" },
      })
    ).rejects.toThrow("The comparison's carrier has no judged result to keep.");
    const after = await workersOfTask(database, rootId);
    expect(after.find(({ id }) => id === second.id)?.judged?.lead).toEqual(
      own.lead
    );
    expect(after.find(({ id }) => id === first.id)?.judged).toBeNull();
  }, 30_000);

  // The cold check of 6 December (M3): two workers of one job asked for one site; one read it and
  // the other was held back from our browser by the job's bound, so its read was refused.
  it("never says a site one worker of the job read as one it couldn't get into", async () => {
    out.reading = { pick: "option_1", holdsOn: "outright" };
    const { said } = await runComparison("refused-across-workers", {
      grid,
      handed,
      refused: [
        [],
        ["https://g-price.example/fees", "https://nobody-read.example/pricing"],
      ],
    });
    // Before: "I couldn't get into g-price.example, so it isn't in this", beside its own price.
    expect(said).not.toContain("I couldn't get into g-price.example");
    // A site no worker of the job read is still said, with its link.
    expect(said).toContain(
      "I couldn't get into nobody-read.example, so it isn't in this: https://nobody-read.example/pricing"
    );
  }, 30_000);
});

/**
 * A lead line or a caption says only a table's rows that say something (PBU9): the live private
 * copies of 2026-12-10 led their pages with "• Microsoft 365 · Not found" and "• Freshsales · Not
 * found". Here Otter's worker finds its HubSpot sync and no price, so the price table is drawn with
 * Otter's row not found: the table says it, and the job's lead lines, the page's line under its
 * title and the message never do.
 */
describe("a planned comparison's lead says only rows that say something (PBU9)", () => {
  it("leaves Otter's empty price row out of the lead's lines and the page's lead, and keeps it in the table", async () => {
    out.reading = { pick: "option_1", holdsOn: "outright" };
    const otterFound = {
      pages: [["o-apps", "Otter syncs notes to Slack."]] as const,
      report: {
        claims: [{ text: "Otter syncs notes to Slack.", evidence: ["o-apps"] }],
        could_not_check: ["Otter's price per seat"],
        grid: [{ item: 2, cells: ["Yes", ""], rests_on: [0] }],
      },
    };
    const { said, judged } = await runComparison("lead-says-something", {
      grid,
      handed: [handed[0], otterFound, handed[2]].flatMap((one) =>
        one === undefined ? [] : [one]
      ),
    });
    const lead = leadOfJob(judged.map((result) => result?.lead));
    expect(lead?.table?.rows[1]).toEqual(["Otter", "Not found"]);
    expect(lead?.table?.saysNothing).toEqual([1]);
    const words = leadWordsOf(controlPlane);
    const lines = jobLeadLines(
      judged.map((result) => result?.lead),
      words
    );
    expect(lines).toContain("• Granola · $14 a user a month");
    expect(lines.join("\n")).not.toContain("• Otter · Not found");
    const page = researchPageRequest({
      title: "Notetaker deep dive",
      request: ask,
      kept: [],
      hedged: [],
      couldNotCheck: [],
      evidence: [],
      unchecked: false,
      lead,
      leadWords: words,
      planned: true,
      words: {
        found: "What I found",
        compared: "What I compared",
        doubted: "Unchecked:",
        gap: "{{gap}}",
        asked: "What you asked",
        checkedNote: "c",
        uncheckedNote: "u",
      },
    });
    expect(page.summary).toContain("• Granola · $14 a user a month");
    expect(page.summary).not.toMatch(/Not found/u);
    expect(said).not.toMatch(/Otter · Not found/u);
  }, 30_000);
});

/**
 * The file their own words asked for, beside the page (CMD4), through the real fan-in: where it
 * could not be made, the words say so in one line, and where it was made, no such line is said.
 */
describe("the file they asked for, beside the page (CMD4)", () => {
  it("says in one line that the PDF could not be made, and none where it was made", async () => {
    out.reading = { pick: "option_1", holdsOn: "outright" };
    out.prepared = { row: { kind: "page" }, besideMissing: "pdf" };
    const missing = await runComparison("beside-missing");
    out.prepared = {
      row: { kind: "page" },
      beside: {
        row: {
          kind: "document",
          id: "00000000-0000-4000-8000-0000000000aa",
          name: "granola-vs-otter.pdf",
          mediaType: "application/pdf",
        },
      },
    };
    const made = await runComparison("beside-made");
    out.prepared = undefined;
    expect(missing.said).toContain(
      "I couldn't make the PDF this time, so everything is on the page. Ask me for the PDF again and I'll make it."
    );
    expect(made.said).not.toContain("I couldn't make the PDF");
  }, 60_000);

  it("says a made PDF held back in the held line, a sheet not made in its own, and a file with no page here (CMD7, CMD9)", async () => {
    out.reading = { pick: "option_1", holdsOn: "outright" };
    out.prepared = { row: { kind: "page" }, besideHeld: true };
    const heldBeside = await runComparison("beside-held");
    out.prepared = { row: { kind: "page" }, besideMissing: "sheet" };
    const sheet = await runComparison("beside-sheet");
    out.prepared = { held: "not_made", form: "pdf" };
    const alone = await runComparison("not-made-alone");
    out.prepared = undefined;
    expect(heldBeside.said).toContain(
      "I left out the file I made for this: it held words from another of your messages."
    );
    expect(heldBeside.said).not.toContain("I couldn't make the PDF");
    expect(sheet.said).toContain(
      "I didn't make a spreadsheet of these findings, so everything is on the page. Ask me for the spreadsheet and I'll make one."
    );
    expect(alone.said).toContain(
      "I couldn't make the PDF this time, so everything is here. Ask me for the PDF again and I'll make it."
    );
  }, 90_000);
});
