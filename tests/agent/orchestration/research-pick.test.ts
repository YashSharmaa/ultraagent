/**
 * The chat's line is the pick of the research page (decisions RPK1 to RPK6), on real SQL through the
 * worker's real hand-back, the real outcome and the real fan-in. The worker's pick is its own field;
 * the judge (stood in for at its boundary, as it asks a model) is asked only about the claims, and
 * the pick stands on the facts it supported, each on a page that was read. The message then leads
 * with that pick and its reason, the page leads with the same words, a fact under the pick that did
 * not stand is named beside it, and no model picks another option. Made-up services and figures.
 */
import { aboutChance, asWrittenChance } from "@tests/helpers/careful-reader";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { seedPrompts, seedRegistry } from "@tests/helpers/prompts";
import * as Database from "@db";
import { bubbleCap } from "@config/settings";
import {
  leadQuestionMs,
  leadScreenMs,
} from "@agent/lib/orchestration/lead-readings";
import { wordsShownIn } from "@core/turn/style-guard";
import { decideOutcome } from "@core/judge/verdict";
import { framedFromModel } from "@core/control-plane/registry/framed";
import type { ClaimJudgment } from "@core/judge/verdict";
import { workerKinds } from "@core/orchestration/kinds";
import type {
  EvidenceItem,
  WorkerClaim,
  WorkerReport,
} from "@core/orchestration/report";
import type { RegisteredText } from "@core/ports/registered-text";
import { backgroundTasks } from "@db/schema/tasks";
import type { JudgedResult } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, saveEvidence, saveTaskReport } from "@db/services/tasks";
import { ZodError } from "zod";
import { framedFromPerson } from "@core/control-plane/registry/framed";
import { storedOf } from "@core/control-plane/registry/pieces";

interface Heard {
  readonly results: string[];
  /** What the judge supports this call; anything else is silent. */
  supports: ReadonlySet<string>;
  /** The system words of each model call that composed words for the message. */
  readonly composerAsked: string[];
  /** What each of those calls was handed to work from: what they asked, the findings, the lead. */
  readonly composerHanded: string[];
  composed: string;
  /** The judged results the page was made from, as the page's maker was handed them. */
  readonly pageFrom: (readonly (JudgedResult | null)[])[];
  /** No page or file was made, so the words carry everything. */
  noPage: boolean;
  /** The check reads the cut part of a long hand-back as extra, so "Want the rest?" holds it. */
  restExtra: boolean;
  /** A file went beside the words, not a page. */
  asFile: boolean;
  /** The decision layer's other readings, a chance of yes by question id; one left out is unread. */
  readings: Record<string, number>;
  /** What each call to the decision layer was asked: its questions' ids and what it was handed. */
  readonly decided: {
    readonly ids: readonly string[];
    readonly input: string;
  }[];
  /** The bubbles each hand-back went as, and what the founders' cap cut, where it went in them. */
  readonly sends: {
    readonly bubbles?: readonly string[] | undefined;
    readonly overflow?: string | undefined;
  }[];
  /** A composer that writes as many words as it is told it may, in place of `composed`. */
  composeTo: ((words: number) => string) | undefined;
  /** The content screen's verdict on what it reads, and what it read. */
  verdict: "clean" | "injected" | "unscreened";
  readonly screened: string[];
  /**
   * How long the screen takes over words holding `words`, and the decision layer over a request
   * that asks `id`: each ends where its call's deadline passes first, as a call cut there does.
   */
  slowScreen: { readonly words: string; readonly ms: number } | undefined;
  slowDecide: { readonly id: string; readonly ms: number } | undefined;
}
const out = vi.hoisted((): Heard => ({
  results: [],
  supports: new Set(),
  composerAsked: [],
  composerHanded: [],
  composed: "",
  pageFrom: [],
  noPage: false,
  restExtra: false,
  asFile: false,
  readings: {},
  decided: [],
  sends: [],
  composeTo: undefined,
  verdict: "clean",
  screened: [],
  slowScreen: undefined,
  slowDecide: undefined,
}));

vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: {
    readonly text: string;
    readonly bubbles?: readonly string[] | undefined;
    readonly overflow?: string | undefined;
  }) => {
    out.results.push(input.text);
    out.sends.push({ bubbles: input.bubbles, overflow: input.overflow });
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/orchestration/judge", () => ({
  judgeResult: async (input: {
    readonly claims: readonly WorkerClaim[];
    readonly evidence: readonly EvidenceItem[];
    readonly mayRetry: boolean;
  }) => {
    const judgments = input.claims.map((claim): ClaimJudgment => ({
      claim,
      state: out.supports.has(claim.text) ? "supported" : "silent",
    }));
    return decideOutcome({
      prompts: seedPrompts,
      // Each with its claim's words as the judge reads them off the report: a model's (PRG244).
      judgments: judgments.map((judged) =>
        Object.assign({ said: framedFromModel(judged.claim.text) }, judged)
      ),
      coverage: "complete",
      mayRetry: false,
    });
  },
}));
// The page went ahead of the words, as research's does (PR9); what it was made from is kept.
vi.mock("@agent/lib/documents/results", () => ({
  prepareResultFile: async (
    _root: { readonly id: string },
    workers: readonly { judged: JudgedResult | null }[]
  ) => {
    out.pageFrom.push(workers.map(({ judged }) => judged));
    return out.noPage
      ? undefined
      : { row: { kind: out.asFile ? "file" : "page" } };
  },
  pageOnWords: async () => undefined,
  pageRidesOnFile: async () => false,
  resultFileCarrier: async () => undefined,
  // No picture is left to go, and nothing was listed to preview (CBK12).
  picturesToGo: async () => false,
  stillToGo: async () => [],
  previewOfJob: async () => ({ listed: [], main: undefined }),
  resultFileLine: () => undefined,
  sendResultFiles: async () => undefined,
}));
/** A call that takes `ms`, or fails as one cut at its deadline does, whichever comes first. */
function takes(ms: number, signal: AbortSignal | undefined) {
  return new Promise<void>((resolve, reject) => {
    const cut = () => {
      const reason: unknown = signal?.reason;
      reject(reason instanceof Error ? reason : new Error("cut"));
    };
    if (signal?.aborted === true) {
      cut();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        cut();
      },
      { once: true }
    );
  });
}
/** This process's own clock, kept before any case fakes it. */
const realSetTimeout = globalThis.setTimeout;
const realTimeout = AbortSignal.timeout.bind(AbortSignal);

/**
 * A job run on a fake clock (SBD12): the slow reads (`takes`) and the lead readings' own deadlines
 * (`leadScreenMs`, `leadQuestionMs`) run on it, so a read that never answers is cut at its deadline
 * with no real wait. The clock moves to its next timer only once the job has had a real moment to
 * settle, so nothing else it does is cut early; every other deadline runs on real time.
 */
async function onFakeClock<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms: number) => {
      if (ms !== leadScreenMs && ms !== leadQuestionMs) return realTimeout(ms);
      const controller = new AbortController();
      setTimeout(() => {
        controller.abort(
          new DOMException("The deadline passed.", "TimeoutError")
        );
      }, ms);
      return controller.signal;
    });
  try {
    const job = { settled: false };
    const done = run().finally(() => {
      job.settled = true;
    });
    const step = async (): Promise<void> => {
      if (job.settled) return;
      await new Promise((resolve) => realSetTimeout(resolve, 20));
      await vi.advanceTimersToNextTimerAsync();
      await step();
    };
    await step();
    return await done;
  } finally {
    timeout.mockRestore();
    vi.useRealTimers();
  }
}
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      // The real registry on its deployed seeds: the questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({
        blob: { get: async () => undefined },
        // The content screen at the port: what it read, and its verdict, set per case (SCV1).
        contentScreen: {
          screen: async (
            input: { readonly text: string },
            ctl?: { readonly signal?: AbortSignal | undefined }
          ) => {
            out.screened.push(input.text);
            if (
              out.slowScreen !== undefined &&
              input.text.includes(out.slowScreen.words)
            ) {
              await takes(out.slowScreen.ms, ctl?.signal);
            }
            return {
              status: out.verdict,
              windows: [],
              canonicalWindows: [],
              ms: 1,
              model: undefined,
              unreadBecause:
                out.verdict === "unscreened" ? ["screen_failed"] : [],
            };
          },
        },
        llm: {
          complete: async (request: {
            messages: readonly [
              {
                readonly content: readonly { readonly text: RegisteredText }[];
              },
              { readonly content: readonly { readonly text: string }[] },
            ];
          }) => {
            // The system part is registered text: what the model reads is its words.
            const system = request.messages[0].content[0]?.text.text ?? "";
            out.composerAsked.push(system);
            out.composerHanded.push(request.messages[1].content[0]?.text ?? "");
            const most = /Use at most (\d+) words/u.exec(system)?.[1];
            return {
              text:
                out.composeTo !== undefined && most !== undefined
                  ? out.composeTo(Number(most))
                  : out.composed,
              // As the port ends a call that finished: a cut one's words never go (SXS4-7).
              finishReason: "stop",
            };
          },
          decide: async (
            request: {
              readonly questions: readonly { readonly id: string }[];
              readonly input: readonly {
                readonly content: readonly { readonly text: string }[];
              }[];
            },
            ctl?: { readonly signal?: AbortSignal | undefined }
          ) => {
            out.decided.push({
              ids: request.questions.map(({ id }) => id),
              input: request.input
                .flatMap((message) => message.content.map(({ text }) => text))
                .join("\n"),
            });
            const slow = out.slowDecide;
            if (
              slow !== undefined &&
              request.questions.some(({ id }) => id === slow.id)
            ) {
              await takes(slow.ms, ctl?.signal);
            }
            return {
              answers: request.questions.flatMap(({ id }) => {
                // The fact-about-option question, where a test sets no reading of its own, is
                // answered as a careful reader does (sb-fix-2).
                const chance =
                  id === "cut_part_was_asked_for" && out.restExtra
                    ? 0.1
                    : (out.readings[id] ??
                      aboutChance(
                        id,
                        request.input
                          .flatMap((message) =>
                            message.content.map(({ text }) => text)
                          )
                          .join("\n")
                      ) ??
                      // A gap's figure read as its words write it (fd-close, OWN197).
                      asWrittenChance(
                        id,
                        request.input
                          .flatMap((message) =>
                            message.content.map(({ text }) => text)
                          )
                          .join("\n")
                      ));
                return chance === undefined
                  ? []
                  : [{ id, probability: chance }];
              }),
              // The chain's first arm, as the gate's port names it (ARM1).
              answeredBy: "typesafe",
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
const { default: plane } = await import("@config/control-plane");
const { researchPageRequest } = await import("@core/pages/research");
const { leadOfJob } = await import("@core/orchestration/pick");
const { leadWordsOf } = await import("@agent/lib/pages/research");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.results.length = 0;
  out.composerAsked.length = 0;
  out.composerHanded.length = 0;
  out.pageFrom.length = 0;
  out.supports = new Set();
  out.composed = "";
  out.noPage = false;
  out.restExtra = false;
  out.asFile = false;
  out.readings = {};
  out.decided.length = 0;
  out.sends.length = 0;
  out.composeTo = undefined;
  out.verdict = "clean";
  out.screened.length = 0;
  out.slowScreen = undefined;
  out.slowDecide = undefined;
});

async function researchJob(
  name: string,
  request: string,
  pages: readonly (readonly [string, string])[],
  report: WorkerReport
) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `pick-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `pick-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-pick-${name}`,
    userId: identity.userId,
    market: "dev",
  });
  const id = randomUUID();
  const spec = workerKinds.research;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-${name}`,
    kind: "research",
    label: "Compared",
    request,
    // Their own words, as a job of theirs keeps them (sb-fix-3: what the figure checks read).
    asked: storedOf([{ framed: framedFromPerson(request) }]),
    assignment: request,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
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
      { id: "s1", kind: "search" as const, source: "web_search", text: "x" },
    ],
  });
  await moveTask(database, { taskId: id, to: "running", now: Date.now() });
  await saveTaskReport(database, { taskId: id, report });
  await concludeWorker(id, { canContinue: false });
  const judged = out.pageFrom.at(-1) ?? [];
  const page = researchPageRequest({
    title: "Compared",
    request,
    kept: judged.flatMap((result) => result?.kept ?? []),
    hedged: judged.flatMap((result) => result?.hedged ?? []),
    couldNotCheck: judged.flatMap((result) => result?.couldNotCheck ?? []),
    evidence: [],
    unchecked: false,
    lead: leadOfJob(judged.map((result) => result?.lead)),
    leadWords: leadWordsOf(plane),
    words: {
      found: "What I found",
      compared: "What I compared",
      doubted:
        "I couldn't double-check these a second way, so take them as my best reading:",
      gap: "I couldn't find out: {{gap}}.",
      asked: "What you asked",
      checkedNote: "Checked.",
      uncheckedNote: "Unchecked.",
    },
  });
  return { said: out.results.at(-1) ?? "", page };
}

// Five meal-kit services and their price for a week of four meals, in Australian dollars.
const kits = [
  ["k1", "Green Fork: A$62 a week for four meals."],
  ["k2", "Pantry Box: A$71 a week for four meals."],
  ["k3", "Little Harvest: A$54 a week for four meals."],
  ["k4", "Supper Club Co: A$79 a week for four meals."],
  ["k5", "Daily Bowl: A$66 a week for four meals."],
] as const;
const kitClaims = kits.map(([id, text]) => ({ text, evidence: [id] }));
const kitReport: WorkerReport = {
  claims: [
    ...kitClaims,
    // The old shape: the pick written as a claim of its own, a judgment nothing states.
    {
      text: "Little Harvest is the best value of the five.",
      evidence: ["k3"],
    },
  ],
  could_not_check: [],
  pick: {
    choice: "Little Harvest",
    reason: "It is A$54 a week, the lowest of the five read.",
    rests_on: [0, 1, 2, 3, 4],
  },
  compared: {
    columns: ["Service", "Four meals a week"],
    rows: kits.map(([, text], at) => ({
      cells: [text.split(":")[0] ?? "", /A\$\d+/u.exec(text)?.[0] ?? ""],
      claim: at,
    })),
  },
};
const kitAsk =
  "Which is the cheapest of these five meal kits for four meals a week?";

/**
 * The decision layer reads the composed words after a lead as recommending no option the lead does
 * not pick, so they may go (RPK5, SXS1-12). Left out, that reading is unread, and they never go.
 */
const backsTheLead = { recommends_another_option: 0.05 } as const;

/** Words with no figure or link, as many as a composer told it may write that many would write. */
const pool = [
  "Granola Business joins no call as a bot, and each person can opt out of training on their notes,",
  "while Fireflies keeps every recording and deletes recordings on a schedule only on its Enterprise plan,",
  "which suits a team that must keep its calls for review and for audit later,",
  "and wants one place for every note and every action item from each meeting it holds in a week.",
]
  .join(" ")
  .split(" ");
function wordsUpTo(count: number) {
  return `${pool.slice(0, count).join(" ").replace(/[,.]$/u, "")}.`;
}

/** The last hand-back went in the founders' shape (FRS1), its bubbles whole, nothing cut. */
function wentWithinCap() {
  const sent = out.sends.at(-1);
  expect(sent?.overflow).toBeUndefined();
  const bubbles = sent?.bubbles ?? [];
  expect(bubbles.length).toBeGreaterThan(0);
  expect(bubbles.length).toBeLessThanOrEqual(bubbleCap.bubbles);
  for (const bubble of bubbles) {
    expect(wordsShownIn(bubble)).toBeLessThanOrEqual(bubbleCap.bubbleWords);
  }
}

/** How many words the last composer was told it may write. */
function wordsAsked() {
  return Number(
    /Use at most (\d+) words/u.exec(out.composerAsked.at(-1) ?? "")?.[1]
  );
}

describe("the chat's line is the research page's pick (RPK1 to RPK6)", () => {
  it("leads the message and the page with the worker's pick and reason, gives the table, and asks no model for another pick", async () => {
    out.supports = new Set(kitClaims.map(({ text }) => text));
    // What a composer would write if it were asked: another option, which must never lead.
    out.composed = "My pick: Green Fork, at A$62 a week.";
    const { said, page } = await researchJob("kits", kitAsk, kits, kitReport);
    // CZ1: "why it was picked is said in the stood facts' own words that name it, never the
    // worker's reason, which nobody judged".
    const lead =
      "My pick: Little Harvest. Little Harvest: A$54 a week for four meals.";
    expect(said.split("\n")[0]).toBe(lead);
    expect(said).not.toMatch(/Green Fork, at/u);
    // The table goes as short rows under the pick in the page's summary, the caption of the
    // card the chat shows, inside the founders' shape of bubbles.
    expect(page.summary?.split("\n")).toEqual([
      lead,
      "• Green Fork · A$62",
      "• Pantry Box · A$71",
      "• Little Harvest · A$54",
      "• Supper Club Co · A$79",
      "• Daily Bowl · A$66",
    ]);
    const blocks = page.sections.flatMap((section) => section.blocks);
    expect(blocks).toContainEqual(
      expect.objectContaining({ type: "pick", title: "Little Harvest" })
    );
    expect(blocks).toContainEqual(
      expect.objectContaining({ type: "table", highlight: 2 })
    );
    // Beside the page, in one bubble (no sources asked, no gap), the lead and the one marker after
    // it fill the founders' shape: no words are composed for a cut to drop, so no composer is
    // asked, and the findings follow the lead as they stood (SXS1-11; SXS1-4 had it asked here,
    // and its words were cut). Where the shape leaves room, a composer is asked and the decision
    // layer reads its words for a pick of their own (SXS1-12, below). Either way the lead's pick
    // is the one pick said.
    expect(out.composerAsked).toEqual([]);
    expect(said.split("\n").filter((line) => /My pick/u.test(line))).toEqual([
      lead,
    ]);
  });

  it("names the fact under the pick that did not stand, and keeps the same pick in the message and on the page", async () => {
    // The pick's own price is the one fact the judge could not find on its page.
    // Another fact that stood still names it (CZ5).
    const delivery = {
      text: "Little Harvest delivers to your door.",
      evidence: ["k3"],
    };
    const report: WorkerReport = {
      ...kitReport,
      claims: [...kitReport.claims, delivery],
      pick: {
        choice: "Little Harvest",
        reason: "It is A$54 a week, the lowest of the five read.",
        rests_on: [0, 1, 2, 3, 4, 6],
      },
    };
    out.supports = new Set([
      ...kitClaims.filter((_, at) => at !== 2).map(({ text }) => text),
      delivery.text,
    ]);
    const { said, page } = await researchJob("doubt", kitAsk, kits, report);
    const [first, second] = said.split("\n");
    // CZ1, as above.
    expect(first).toBe(
      "My pick: Little Harvest. Little Harvest delivers to your door."
    );
    // CL2: one doubt line. Row ANA1: the doubt is said as the fact, the marker just before it.
    expect(second).toBe(
      "I couldn't double-check this part a second way: Little Harvest: A$54 a week for four meals."
    );
    expect(page.summary?.split("\n").slice(0, 2)).toEqual([first, second]);
    expect(said).not.toMatch(/My pick: (?!Little Harvest)/u);
  });

  it("says a pick resting on a fact no page that was read states, never as fact", async () => {
    // A route question: the fastest connection's time comes only from a search listing.
    const report: WorkerReport = {
      claims: [
        { text: "The coastal bus takes 3 h 10 min.", evidence: ["s1"] },
        { text: "The coastal bus leaves every 30 minutes.", evidence: ["b1"] },
        { text: "The inland train takes 3 h 40 min.", evidence: ["t1"] },
      ],
      could_not_check: [],
      pick: {
        choice: "The coastal bus",
        reason: "It leaves every 30 minutes and is the quickest at 3 h 10 min.",
        rests_on: [0, 1, 2],
      },
    };
    out.supports = new Set(report.claims.map(({ text }) => text));
    const { said, page } = await researchJob(
      "route",
      "What's the best way from Portmere to Haldon by public transport?",
      [
        ["b1", "Coastal bus: every 30 minutes."],
        ["t1", "Inland train: 3 h 40 min."],
      ],
      report
    );
    // CL2 and CZ1, as above.
    expect(said.split("\n").slice(0, 2)).toEqual([
      "My pick: The coastal bus. The coastal bus leaves every 30 minutes.",
      // Row ANA1: the doubt said as the fact, the marker just before it.
      "I couldn't double-check this part a second way: The coastal bus takes 3 h 10 min.",
    ]);
    expect(page.summary?.startsWith("My pick: The coastal bus.")).toBe(true);
  });

  it("with no page, says a fact the lead gives once, and the one fact it does not give after it (CZ1)", async () => {
    // A library's opening hours, in Dutch: two parts answered from two facts, a third fact beside.
    const report: WorkerReport = {
      claims: [
        { text: "De bibliotheek is op zondag gesloten.", evidence: ["l1"] },
        {
          text: "Op werkdagen opent de bibliotheek om 9:30.",
          evidence: ["l1"],
        },
        { text: "Lenen is gratis tot 18 jaar.", evidence: ["l1"] },
      ],
      could_not_check: [],
      parts: [
        { asked: "Zondag", answer: "Dicht.", rests_on: [0] },
        { asked: "Openingstijd", answer: "Om 9:30.", rests_on: [1] },
      ],
    };
    out.noPage = true;
    out.supports = new Set(report.claims.map(({ text }) => text));
    const { said, page } = await researchJob(
      "library",
      "Is de bibliotheek op zondag open, en hoe laat opent ze?",
      [["l1", "Zondag gesloten. Ma-vr 9:30-18:00. Gratis lid tot 18 jaar."]],
      report
    );
    expect(said.split("\n").slice(0, 2)).toEqual([
      "Zondag: De bibliotheek is op zondag gesloten.",
      "Openingstijd: Op werkdagen opent de bibliotheek om 9:30.",
    ]);
    expect(said.split("De bibliotheek is op zondag gesloten.")).toHaveLength(2);
    expect(said).toContain("Lenen is gratis tot 18 jaar.");
    // On the page too, a fact a part's answer says is not listed again under it.
    const lists = page.sections
      .flatMap((section) => section.blocks)
      .flatMap((block) => (block?.type === "list" ? [block.items] : []));
    expect(lists).toEqual([
      [
        "Zondag: De bibliotheek is op zondag gesloten.",
        "Openingstijd: Op werkdagen opent de bibliotheek om 9:30.",
      ],
      ["Lenen is gratis tot 18 jaar."],
    ]);
  });

  // Lane P step P2 (SXS2-P2-1): x1's words after the lead (SXS1-4) said a finding the lead had
  // just called not found, since a fact that links its own page never held. It holds now, so the
  // part is answered and nothing after it can say otherwise (49).
  it("answers a part whose stood fact links the page it was read from, and what follows the lead never contradicts it (SXS1-4)", async () => {
    const report: WorkerReport = {
      claims: [
        {
          text: "[FORM GST RFD-11](https://g1.example/): an exporter files the LUT on the portal before the first export of each financial year.",
          evidence: ["g1"],
        },
        {
          text: "Exports under an LUT go out without paying IGST.",
          evidence: ["g1"],
        },
        {
          text: "An LUT holds for one financial year and is filed again for the next.",
          evidence: ["g1"],
        },
      ],
      could_not_check: [],
      parts: [
        {
          asked: "What do we file, when and where?",
          answer: "The LUT, each year, on the portal.",
          rests_on: [0],
        },
        { asked: "Do we pay IGST?", answer: "No.", rests_on: [1] },
      ],
    };
    out.noPage = true;
    out.supports = new Set(report.claims.map(({ text }) => text));
    out.readings = { ...backsTheLead };
    out.composed =
      "An LUT holds for one financial year and is filed again for the next.";
    const { said } = await researchJob(
      "lut",
      "We export services. What do we file, when and where, and do we pay IGST? Official sources please.",
      [
        [
          "g1",
          "Letter of Undertaking in FORM GST RFD-11: filed on the portal for each financial year, before the first export, to export without paying IGST.",
        ],
      ],
      report
    );
    expect(said.split("\n").slice(0, 2)).toEqual([
      "What do we file, when and where: FORM GST RFD-11 https://g1.example/: an exporter files the LUT on the portal before the first export of each financial year.",
      "Do we pay IGST: Exports under an LUT go out without paying IGST.",
    ]);
    expect(said).not.toMatch(/couldn't find this/u);
    expect(said).toContain(
      "An LUT holds for one financial year and is filed again for the next."
    );
  });

  it("says what could not be confirmed of their ask right under the pick, ahead of the pick's own doubts (CY4)", async () => {
    // A lodge for someone travelling with a large dog: the pick stands on its address, two long
    // facts under it did not stand, and the dog policy was not found on any page read.
    const report: WorkerReport = {
      claims: [
        {
          text: "Fernhill Lodge is at 14 Quarry Lane, Ambleside, a short walk from the lake.",
          evidence: ["f1"],
        },
        {
          text: "Fernhill Lodge lists six ground-floor rooms with their own doors to the garden, each with a tiled floor, a walk-in shower and space for a dog bed beside the window.",
          evidence: ["f1"],
        },
        {
          text: "Fernhill Lodge serves breakfast from 7:30 to 10:00 in a conservatory where guests with dogs can sit apart from the main dining room on the terrace side.",
          evidence: ["f1"],
        },
      ],
      could_not_check: ["Whether a 30 kg dog may stay"],
      pick: {
        choice: "Fernhill Lodge",
        reason: "Ground-floor rooms open onto the garden.",
        rests_on: [0, 1, 2],
      },
    };
    out.supports = new Set([report.claims[0]?.text ?? ""]);
    // The check reads a caveat as extra, so only the sent bubbles reach them unasked.
    out.restExtra = true;
    const { said } = await researchJob(
      "lodge",
      "Find me one place to stay in Ambleside with my 30 kg dog",
      [
        [
          "f1",
          "Fernhill Lodge, 14 Quarry Lane, Ambleside. Rooms and breakfast.",
        ],
      ],
      report
    );
    const lines = said.split("\n");
    expect(lines[0]).toBe(
      "My pick: Fernhill Lodge. Fernhill Lodge is at 14 Quarry Lane, Ambleside, a short walk from the lake."
    );
    expect(lines[1]).toBe(
      // Row AZ10 (under ANA1): the worker's first gap, said as what it couldn't find out.
      "I couldn't find out: Whether a 30 kg dog may stay."
    );
    // Row ANA1: the pick's own doubts follow, said as facts after the marker, which a cut for
    // length never takes off.
    expect(
      lines[2]?.startsWith("I couldn't double-check this part a second way: ")
    ).toBe(true);
    // Said once, never again after the lead.
    expect(said.split("Whether a 30 kg dog may stay")).toHaveLength(2);
  });

  it("says what could not be confirmed of their ask under the line that no pick is named, with a file beside it too (CY4)", async () => {
    const report: WorkerReport = {
      claims: [
        {
          text: "Fernhill Lodge is at 14 Quarry Lane, Ambleside.",
          evidence: ["s1"],
        },
      ],
      could_not_check: ["Whether a 30 kg dog may stay"],
      pick: {
        choice: "Fernhill Lodge",
        reason: "Ground-floor rooms.",
        rests_on: [0],
      },
    };
    // It stood only on a search listing, so nothing under the pick was read (RPK2).
    out.supports = new Set([report.claims[0]?.text ?? ""]);
    out.asFile = true;
    const { said } = await researchJob(
      "lodge-file",
      "Find me one place to stay in Ambleside with my 30 kg dog",
      [["f1", "Fernhill Lodge, 14 Quarry Lane, Ambleside."]],
      report
    );
    // Row ANA1: a pick resting only on a listing is still named, its fact beside it with the
    // marker; what could not be confirmed of their ask still goes right under the pick (CY4).
    expect(said.split("\n").slice(0, 3)).toEqual([
      "My pick: Fernhill Lodge.",
      // Row AZ10 (under ANA1): the worker's first gap, said as what it couldn't find out.
      "I couldn't find out: Whether a 30 kg dog may stay.",
      "I couldn't double-check this part a second way: Fernhill Lodge is at 14 Quarry Lane, Ambleside.",
    ]);
  });

  // Row ANA1: with nothing under it supported, the worker's own pick is still named, its facts
  // beside it with the marker, and no model is asked for another.
  it("names the worker's pick with its marker when nothing under it stood, and asks no model for one", async () => {
    out.supports = new Set();
    out.composed = "My pick: Green Fork.";
    const report: WorkerReport = {
      ...kitReport,
      claims: [
        ...kitClaims,
        { text: "Extra kits ship weekly.", evidence: ["k1"] },
      ],
      compared: undefined,
    };
    out.supports = new Set(["Extra kits ship weekly."]);
    const { said } = await researchJob("none", kitAsk, kits, report);
    expect(said.startsWith("My pick: Little Harvest.")).toBe(true);
    expect(said).toMatch(/I couldn't double-check this part a second way: /u);
    expect(said).not.toMatch(/Green Fork\./u);
  });
});

/**
 * The acceptance run of 2026-11-26 (scenario 06): beside its file the research answer was the lead
 * alone, "My pick: Fireflies Pro." over the table's rows as fragments, "• Fireflies Pro ·
 * Enterprise required for auto-delete • Granola Business · Bot-free; individual training opt-out".
 * The run's own pick and rows; made-up pages and findings otherwise.
 */
describe("a research answer beside its page or file reads in sentences (SXS1-4)", () => {
  const notes = [
    ["f1", "Fireflies Pro: Enterprise required for auto-delete."],
    ["g1", "Granola Business: Bot-free; individual training opt-out."],
    ["f2", "Fireflies Pro: $18 a seat monthly, or $10 a seat billed yearly."],
  ] as const;
  const report: WorkerReport = {
    claims: [
      {
        text: "Fireflies Pro deletes recordings on a schedule only on Enterprise: Enterprise required for auto-delete.",
        evidence: ["f1"],
      },
      {
        text: "Granola Business joins no call as a bot, and each person can opt out of training: Bot-free; individual training opt-out.",
        evidence: ["g1"],
      },
      {
        text: "Fireflies Pro costs $18 a seat monthly, or $10 a seat billed yearly.",
        evidence: ["f2"],
      },
    ],
    could_not_check: [],
    pick: {
      choice: "Fireflies Pro",
      reason: "It keeps recordings and can delete them on a schedule.",
      rests_on: [0],
    },
    compared: {
      columns: ["Notetaker", "Recordings and training"],
      rows: [
        {
          cells: ["Fireflies Pro", "Enterprise required for auto-delete"],
          claim: 0,
        },
        {
          cells: ["Granola Business", "Bot-free; individual training opt-out"],
          claim: 1,
        },
      ],
    },
  };
  const ask =
    "I need a proper deep dive: compare Granola, Otter and Fireflies as the meeting notetaker for a 10-person startup. Give me sources and a clear recommendation.";
  const why =
    "Granola Business joins no call as a bot, and each person can opt out of training.";

  it.each([
    ["beside its page", false],
    ["beside its file", true],
  ])(
    "says the pick, then the composer's sentences carrying on from it, %s, and never a table row as a fragment",
    async (_where, asFile) => {
      out.asFile = asFile;
      out.supports = new Set(report.claims.map(({ text }) => text));
      out.composed = why;
      // The check reads what the composer left out as extra, so its words stand (QY4).
      out.restExtra = true;
      // The decision layer reads the words as backing the lead's pick, so they go (SXS1-12).
      out.readings = { ...backsTheLead };
      const { said } = await researchJob(
        `notetakers-${String(asFile)}`,
        ask,
        notes,
        report
      );
      expect(said.split("\n")[0]).toMatch(/^My pick: Fireflies Pro\./u);
      expect(said).toContain(why);
      expect(said).not.toMatch(/ · |^• /mu);
      // The composer was handed the lead it carries on from, and told the pick is said.
      expect(out.composerAsked).toHaveLength(1);
      expect(out.composerAsked[0]).toContain("<said_before>");
      expect(out.composerHanded[0]).toMatch(
        /<said_before>\nMy pick: Fireflies Pro\./u
      );
    }
  );
});

/**
 * The step's cold check (SXS1-10): a figure that only a fact nothing read could confirm gives is
 * said once, on the line that carries its marker. The lead's doubt line counted as stood for the
 * composer's figures, so "Little Harvest costs A$54 a week" went out unmarked right after "I
 * couldn't double-check this part a second way: Little Harvest: A$54 a week for four meals."
 */
describe("a figure only an unconfirmed fact gives is never said as fact after the lead (ANA1, SXS1-10)", () => {
  const delivery = {
    text: "Little Harvest delivers to your door.",
    evidence: ["k3"],
  };
  // No claim of its own for the pick, so the one fact nothing read confirmed is the pick's price,
  // and the shape leaves the composer room after the lead beside a page and a file too.
  const report: WorkerReport = {
    ...kitReport,
    claims: [...kitClaims, delivery],
    pick: {
      choice: "Little Harvest",
      reason: "It is A$54 a week, the lowest of the five read.",
      rests_on: [0, 1, 2, 3, 4, 5],
    },
  };
  const doubtLine =
    "I couldn't double-check this part a second way: Little Harvest: A$54 a week for four meals.";
  // The cold check's words: the price nothing read confirmed, said again with no marker.
  const restated =
    "Little Harvest costs A$54 a week for four meals, the lowest of the five.";

  it.each([
    ["beside its page", false, false],
    ["beside its file", true, false],
    ["with no page or file", false, true],
  ])("%s", async (where, asFile, noPage) => {
    out.asFile = asFile;
    out.noPage = noPage;
    out.restExtra = true;
    out.readings = { ...backsTheLead };
    // The pick's own price is the one fact the judge could not find on its page.
    out.supports = new Set([
      ...kitClaims.filter((_, at) => at !== 2).map(({ text }) => text),
      delivery.text,
    ]);
    out.composed = restated;
    const { said } = await researchJob(
      `unconfirmed-${where.replaceAll(" ", "-")}`,
      `${kitAsk} Give me sources.`,
      kits,
      report
    );
    expect(said.split("\n").slice(0, 2)).toEqual([
      "My pick: Little Harvest. Little Harvest delivers to your door.",
      doubtLine,
    ]);
    // A composer was asked, and wrote the price again with no marker.
    expect(out.composerAsked).toHaveLength(1);
    // A$54 is said once, on the line with its marker, and nowhere else.
    expect(said.split("\n").filter((line) => line.includes("A$54"))).toEqual([
      doubtLine,
    ]);
    // Nor is the composer told that the lines said before its words are true: one of them says it
    // could not be checked.
    for (const asked of out.composerAsked) {
      expect(asked).not.toMatch(/are true/u);
    }
  });

  // The lead says a fact nothing read confirmed by its first sentence alone; what follows it is
  // past the lead, and was handed to the composer bare: "Delivery adds A$9 a week" went out with no
  // marker after the lead, in all three places (the step's cold check, SXS1-10).
  const twoSentences = {
    text: "Little Harvest: A$54 a week for four meals. Delivery adds A$9 a week.",
    evidence: ["k3"],
  };
  const partly: WorkerReport = {
    ...report,
    claims: [
      ...kitClaims.slice(0, 2),
      twoSentences,
      ...kitClaims.slice(3),
      delivery,
    ],
  };

  it.each([
    ["beside its page", false, false],
    ["beside its file", true, false],
    ["with no page or file", false, true],
  ])(
    "%s, never says the rest of a fact the lead gives only in part without a marker",
    async (where, asFile, noPage) => {
      out.asFile = asFile;
      out.noPage = noPage;
      out.restExtra = true;
      out.readings = { ...backsTheLead };
      out.supports = new Set([
        ...kitClaims.filter((_, at) => at !== 2).map(({ text }) => text),
        delivery.text,
      ]);
      out.composed = "Delivery adds A$9 a week to Little Harvest.";
      const { said } = await researchJob(
        `partly-${where.replaceAll(" ", "-")}`,
        `${kitAsk} Give me sources.`,
        kits,
        partly
      );
      expect(said.split("\n").slice(0, 2)).toEqual([
        "My pick: Little Harvest. Little Harvest delivers to your door.",
        doubtLine,
      ]);
      // Wherever A$9 is said, it is on a line with its marker, or under the one marker at the end a
      // page takes for what it composes with the rest (ANA1). A cut may leave it to the file.
      const lines = said.split("\n");
      const endMarked = lines.some((line) =>
        line.startsWith("I couldn't double-check all of this a second way")
      );
      for (const line of lines.filter((one) => one.includes("A$9"))) {
        expect({
          line,
          marked:
            endMarked ||
            line.startsWith("I couldn't double-check this part a second way: "),
        }).toEqual({ line, marked: true });
      }
    }
  );

  it("with no page or file, says what the lead leaves of such a fact on a line of its own, with its marker", async () => {
    out.noPage = true;
    out.restExtra = true;
    out.readings = { ...backsTheLead };
    out.supports = new Set([
      ...kitClaims.filter((_, at) => at !== 2).map(({ text }) => text),
      delivery.text,
    ]);
    out.composed = "Green Fork is next at A$62 a week.";
    const { said } = await researchJob(
      "partly-rest",
      `${kitAsk} Give me sources.`,
      kits,
      partly
    );
    expect(said.split("\n")).toContain(
      "I couldn't double-check this part a second way: Delivery adds A$9 a week."
    );
    // Said once: the lead's first sentence of it is not said again.
    expect(said.split("Little Harvest: A$54 a week")).toHaveLength(2);
  });

  it("says again a figure the pick's own reason gives, which stood", async () => {
    out.noPage = true;
    out.restExtra = true;
    // The composed words' "the five" is read on the decision layer as their "these five meal
    // kits" (OWN186): a careful reader's yes, which the shared stand-in, reading the whole sentence
    // against that one passage, does not give.
    out.readings = { ...backsTheLead, working_holds_1: 0.95 };
    out.supports = new Set(kitClaims.map(({ text }) => text));
    const again =
      "Little Harvest is the cheapest of the five at A$54 a week, and Green Fork is next at A$62.";
    out.composed = again;
    const { said } = await researchJob("stood-again", kitAsk, kits, kitReport);
    expect(said.split("\n")[0]).toBe(
      "My pick: Little Harvest. Little Harvest: A$54 a week for four meals."
    );
    expect(said).toContain(again);
  });
});

/**
 * The acceptance run's research ask (06, 2026-11-26) and the run's own gap line, with its lead as the
 * run's went, the pick alone, and with the pick's reason. In the run each finding opened with a link
 * its page does not state, so the reason was cut and the pick led alone ("My pick: Fireflies
 * Pro."). The step's cold check (SXS1-11) added the run's gap line to SXS1-4's test, and beside a
 * page or a file the shape cut the composer's words, paid for, whole.
 */
const runAsk =
  "I need a proper deep dive, not a quick answer: compare Granola, Otter and Fireflies as the meeting notetaker for a 10-person startup. Cover current pricing per seat, what each does with our recordings and transcripts (retention, and whether they train on our data), and integrations with Google Calendar, Slack and HubSpot. Give me sources and a clear recommendation. Take the time you need and tell me when you're done.";
const runGap =
  "Exact Otter/Fireflies Slack tier gates and Fireflies Free HubSpot entitlement";
const gapLine = `I couldn't find out: ${runGap}.`;
/**
 * The run's own lead with the round-2 diagnosis's y2 fold-in, as both of round 2's lanes built it
 * (decisions SXSF-1, SXS2-P2-1): a link in a fact is read as its label, so nothing inside it ends a
 * clause, and each read page's own address goes with its words, so the link to the page the fact
 * was read from holds. The one fact under the pick holds as said and is said as its reason, with its
 * link, which the chat shows as the label and then the address. On the base both lanes of round 1
 * merged into, lane Y's rule that a pick goes only with its reason (SXSY2-8) named no pick here,
 * since no clause of that fact held as said ("I haven't named a pick ...", SXB2), and lane X's own
 * tree said the pick alone ("My pick: Fireflies Pro.", SXS1-11).
 */
const noPickLine =
  "I haven't named a pick, because nothing I found backs one over the others.";
const runLead =
  "My pick: Fireflies Pro. Fireflies billing guide https://f2.example/: Pro $18 monthly or $10 on annual billing per seat.";
const runPages = [
  [
    "f1",
    "Fireflies auto-delete is for Enterprise. Enterprise required for auto-delete.",
  ],
  [
    "g1",
    "Granola pricing: Basic $0, Business $14 per seat monthly. Bot-free; individual training opt-out.",
  ],
  [
    "f2",
    "Fireflies billing: Pro $18 monthly or $10 on annual billing per seat.",
  ],
] as const;
const runReport: WorkerReport = {
  claims: [
    {
      text: "[Fireflies auto-delete](https://f1.example/) is Enterprise-only: Enterprise required for auto-delete.",
      evidence: ["f1"],
    },
    {
      text: "[Granola pricing](https://g1.example/): Basic $0, Business $14 per seat monthly; Bot-free; individual training opt-out.",
      evidence: ["g1"],
    },
    {
      text: "[Fireflies billing guide](https://f2.example/): Pro $18 monthly or $10 on annual billing per seat.",
      evidence: ["f2"],
    },
  ],
  could_not_check: [runGap],
  pick: {
    choice: "Fireflies Pro",
    reason: "It keeps recordings and can delete them on a schedule.",
    rests_on: [2],
  },
};
/**
 * The run's report with a pick no fact under it names (CZ5), so none is named, as SXB2 had the
 * run's own: the shape after a lead that names no pick, kept as these cases held it.
 */
const noPickReport: WorkerReport = {
  ...runReport,
  pick: {
    choice: "Otter Business",
    reason: "It joins every call.",
    rests_on: [2],
  },
};
const reasonPages = [
  ["f1", "Fireflies Pro: Enterprise required for auto-delete."],
  ["g1", "Granola Business: Bot-free; individual training opt-out."],
  ["f2", "Fireflies Pro: $18 a seat monthly, or $10 a seat billed yearly."],
] as const;
const reasonReport: WorkerReport = {
  claims: [
    {
      text: "Fireflies Pro deletes recordings on a schedule only on Enterprise: Enterprise required for auto-delete.",
      evidence: ["f1"],
    },
    {
      text: "Granola Business joins no call as a bot, and each person can opt out of training: Bot-free; individual training opt-out.",
      evidence: ["g1"],
    },
    {
      text: "Fireflies Pro costs $18 a seat monthly, or $10 a seat billed yearly.",
      evidence: ["f2"],
    },
  ],
  could_not_check: [runGap],
  pick: {
    choice: "Fireflies Pro",
    reason: "It keeps recordings and can delete them on a schedule.",
    rests_on: [0],
  },
};
const reasonLead =
  "My pick: Fireflies Pro. Fireflies Pro deletes recordings on a schedule only on Enterprise: Enterprise required for auto-delete.";
const fileLine = "The detail and sources are in the file.";

describe("the run's own research answer, in the shape it goes in (SXS1-11)", () => {
  it.each([
    ["beside its page", false, 20],
    ["beside its file", true, 15],
  ])(
    "after a lead that names no pick (SXB2), %s: the composer's words, as many as the shape leaves, all of them said",
    async (_where, asFile, least) => {
      out.asFile = asFile;
      out.supports = new Set(noPickReport.claims.map(({ text }) => text));
      out.restExtra = true;
      out.readings = { ...backsTheLead };
      out.composeTo = wordsUpTo;
      const { said } = await researchJob(
        `run06-${String(asFile)}`,
        runAsk,
        runPages,
        noPickReport
      );
      expect(said.split("\n").slice(0, 2)).toEqual([noPickLine, gapLine]);
      expect(out.composerAsked).toHaveLength(1);
      expect(wordsAsked()).toBeGreaterThanOrEqual(least);
      expect(said).toContain(wordsUpTo(wordsAsked()));
      expect(said).not.toMatch(/ · |^• /mu);
      expect(said.split("\n").at(-1) === fileLine).toBe(asFile);
      wentWithinCap();
    }
  );

  // The run's own lead is the pick and its reason again (the y2 fold-in, SXSF-1), so it goes in the
  // shape the pick-with-reason cases below hold: the reason takes room the pick alone left the
  // composer (20 words beside the page and 15 beside the file when it went alone, SXS1-11).
  it("after the run's own pick and its reason beside its page: the composer's words, as many as the shape leaves, all of them said", async () => {
    out.supports = new Set(runReport.claims.map(({ text }) => text));
    out.restExtra = true;
    out.readings = { ...backsTheLead };
    out.composeTo = wordsUpTo;
    const { said } = await researchJob(
      "run06-pick-false",
      runAsk,
      runPages,
      runReport
    );
    expect(said.split("\n").slice(0, 2)).toEqual([runLead, gapLine]);
    expect(out.composerAsked).toHaveLength(1);
    expect(wordsAsked()).toBeGreaterThanOrEqual(10);
    expect(said).toContain(wordsUpTo(wordsAsked()));
    expect(said).not.toMatch(/ · |^• /mu);
    expect(said.split("\n").at(-1)).not.toBe(fileLine);
    wentWithinCap();
  });

  it("after the run's own pick, its reason and the gap beside its file: no composer is paid for words the shape has no room for", async () => {
    out.asFile = true;
    out.supports = new Set(runReport.claims.map(({ text }) => text));
    out.restExtra = true;
    out.readings = { ...backsTheLead };
    out.composeTo = wordsUpTo;
    const { said } = await researchJob(
      "run06-pick-true",
      runAsk,
      runPages,
      runReport
    );
    // The lead, the gap and the file's line fill the shape: nothing is composed, and the findings
    // follow the lead as they stood, the cut part read as extra (QY4).
    expect(out.composerAsked).toEqual([]);
    expect(said.split("\n")).toEqual([runLead, gapLine, fileLine]);
    expect(said).not.toMatch(/ · |^• /mu);
    const sent = out.sends.at(-1);
    expect(sent?.overflow).toContain(
      "Granola pricing https://g1.example/: Basic $0, Business $14 per seat monthly"
    );
    expect(sent?.bubbles?.length).toBeLessThanOrEqual(bubbleCap.bubbles);
  });

  // Lane P step P2 (SXS2-P2-1): the run's own report, whose one fact under the pick opens with a
  // link to the page it was read from, now leads with the pick and that fact as its reason, and
  // the shape after it is the one a pick with its reason leaves.
  it("the run's own report leads with its pick and the reason its linked fact gives, beside its page", async () => {
    out.supports = new Set(runReport.claims.map(({ text }) => text));
    out.restExtra = true;
    out.readings = { ...backsTheLead };
    out.composeTo = wordsUpTo;
    const { said } = await researchJob(
      "run06-own-page",
      runAsk,
      runPages,
      runReport
    );
    expect(said.split("\n").slice(0, 2)).toEqual([runLead, gapLine]);
    expect(said).not.toContain(noPickLine);
    expect(out.composerAsked).toHaveLength(1);
    expect(wordsAsked()).toBeGreaterThanOrEqual(10);
    expect(said).toContain(wordsUpTo(wordsAsked()));
    wentWithinCap();
  });

  it("the run's own report leads with its pick and its reason beside its file, and pays no composer the shape has no room for", async () => {
    out.asFile = true;
    out.supports = new Set(runReport.claims.map(({ text }) => text));
    out.restExtra = true;
    out.readings = { ...backsTheLead };
    out.composeTo = wordsUpTo;
    const { said } = await researchJob(
      "run06-own-file",
      runAsk,
      runPages,
      runReport
    );
    expect(out.composerAsked).toEqual([]);
    expect(said.split("\n")).toEqual([runLead, gapLine, fileLine]);
    expect(out.sends.at(-1)?.overflow).toContain(
      "Business $14 per seat monthly"
    );
    expect(out.sends.at(-1)?.bubbles?.length).toBeLessThanOrEqual(
      bubbleCap.bubbles
    );
  });

  it("after the pick and its reason beside its page: the words the shape still leaves, all of them said", async () => {
    out.supports = new Set(reasonReport.claims.map(({ text }) => text));
    out.restExtra = true;
    out.readings = { ...backsTheLead };
    out.composeTo = wordsUpTo;
    const { said } = await researchJob(
      "run06-reason-page",
      runAsk,
      reasonPages,
      reasonReport
    );
    expect(said.split("\n").slice(0, 2)).toEqual([reasonLead, gapLine]);
    expect(out.composerAsked).toHaveLength(1);
    expect(wordsAsked()).toBeGreaterThanOrEqual(10);
    expect(said).toContain(wordsUpTo(wordsAsked()));
    wentWithinCap();
  });

  it("after the pick, its reason and the gap beside its file: no composer is paid for words the shape has no room for", async () => {
    out.asFile = true;
    out.supports = new Set(reasonReport.claims.map(({ text }) => text));
    out.restExtra = true;
    out.readings = { ...backsTheLead };
    out.composeTo = wordsUpTo;
    const { said } = await researchJob(
      "run06-reason-file",
      runAsk,
      reasonPages,
      reasonReport
    );
    // The lead, the gap and the file's line fill the shape: nothing is composed, and the findings
    // follow the lead as they stood, which the shape holds for the file here, the cut part read
    // as extra (QY4); read as asked for, they go whole.
    expect(out.composerAsked).toEqual([]);
    expect(said.split("\n")).toEqual([reasonLead, gapLine, fileLine]);
    const sent = out.sends.at(-1);
    expect(sent?.overflow).toContain(
      "Fireflies Pro costs $18 a seat monthly, or $10 a seat billed yearly."
    );
    expect(sent?.bubbles?.length).toBeLessThanOrEqual(bubbleCap.bubbles);
  });

  // What production does in this shape when the decision layer reads otherwise (MW4, QY4): the
  // composed words go only on a reading that the findings they leave out were not asked for.
  it("with nothing read, says every finding as it stood after the lead, whole, never the composer's words", async () => {
    out.asFile = true;
    out.supports = new Set(noPickReport.claims.map(({ text }) => text));
    out.composeTo = wordsUpTo;
    const { said } = await researchJob(
      "run06-unread",
      runAsk,
      runPages,
      noPickReport
    );
    const lines = said.split("\n");
    expect(lines.slice(0, 2)).toEqual([noPickLine, gapLine]);
    expect(said).not.toContain(wordsUpTo(5).replace(/\.$/u, ""));
    for (const finding of [
      "Fireflies auto-delete",
      "is Enterprise-only: Enterprise required for auto-delete.",
      "Granola pricing",
      "Business $14 per seat monthly",
      "Fireflies billing guide",
      "Pro $18 monthly or $10 on annual billing per seat.",
    ]) {
      expect(said).toContain(finding);
    }
    expect(said).not.toMatch(/ · |^• /mu);
    expect(lines.at(-1)).toBe(fileLine);
    // QY4: what the shape would cut was not read as extra, so it went whole.
    expect(out.sends.at(-1)?.bubbles).toBeUndefined();
  });

  it("with the left-out findings read as asked for, says every finding as it stood after the lead, whole (MW4)", async () => {
    out.asFile = true;
    out.supports = new Set(noPickReport.claims.map(({ text }) => text));
    out.readings = { ...backsTheLead, cut_part_was_asked_for: 0.9 };
    out.composeTo = wordsUpTo;
    const { said } = await researchJob(
      "run06-asked",
      runAsk,
      runPages,
      noPickReport
    );
    expect(said.split("\n").slice(0, 2)).toEqual([noPickLine, gapLine]);
    expect(said).not.toContain(wordsUpTo(5).replace(/\.$/u, ""));
    expect(said).toContain(
      "Pro $18 monthly or $10 on annual billing per seat."
    );
    expect(out.sends.at(-1)?.bubbles).toBeUndefined();
    // MW4's reading is handed everything that went before the cut part: the lead's lines too.
    const mw4 = out.decided.find(({ ids }) =>
      ids.includes("cut_part_was_asked_for")
    );
    expect(mw4?.input).toContain(`<sent_part>\n${noPickLine}\n${gapLine}`);
  });

  // The same two after the run's own pick and its reason (the y2 fold-in, SXSF-1, SXS2-P2-1).
  it("with nothing read, says every finding as it stood after the run's own pick and its reason, whole, never the composer's words", async () => {
    out.asFile = true;
    out.supports = new Set(runReport.claims.map(({ text }) => text));
    out.composeTo = wordsUpTo;
    const { said } = await researchJob(
      "run06-pick-unread",
      runAsk,
      runPages,
      runReport
    );
    const lines = said.split("\n");
    expect(lines.slice(0, 2)).toEqual([runLead, gapLine]);
    expect(said).not.toContain(wordsUpTo(5).replace(/\.$/u, ""));
    for (const finding of [
      "Fireflies auto-delete",
      "is Enterprise-only: Enterprise required for auto-delete.",
      "Granola pricing",
      "Business $14 per seat monthly",
      "Fireflies billing guide",
      "Pro $18 monthly or $10 on annual billing per seat.",
    ]) {
      expect(said).toContain(finding);
    }
    expect(said).not.toMatch(/ · |^• /mu);
    expect(lines.at(-1)).toBe(fileLine);
    // QY4: what the shape would cut was not read as extra, so it went whole.
    expect(out.sends.at(-1)?.bubbles).toBeUndefined();
  });

  it("with the left-out findings read as asked for, says every finding as it stood after the run's own pick and its reason, whole (MW4)", async () => {
    out.asFile = true;
    out.supports = new Set(runReport.claims.map(({ text }) => text));
    out.readings = { ...backsTheLead, cut_part_was_asked_for: 0.9 };
    out.composeTo = wordsUpTo;
    const { said } = await researchJob(
      "run06-pick-asked",
      runAsk,
      runPages,
      runReport
    );
    expect(said.split("\n").slice(0, 2)).toEqual([runLead, gapLine]);
    expect(said).not.toContain(wordsUpTo(5).replace(/\.$/u, ""));
    expect(said).toContain(
      "Pro $18 monthly or $10 on annual billing per seat."
    );
    expect(out.sends.at(-1)?.bubbles).toBeUndefined();
    // MW4's reading is handed everything that went before the cut part: the lead's lines too.
    const mw4 = out.decided.find(({ ids }) =>
      ids.includes("cut_part_was_asked_for")
    );
    expect(mw4?.input).toContain(`<sent_part>\n${runLead}\n${gapLine}`);
  });
});

/**
 * Lane P step P2 (decision SXS2-P2-5): the acceptance run's invoice answer (39) said its one finding
 * beside its page with its gap line and no marker, since the marker went last among the notes and
 * the founders' two bubbles cut it. One finding is composed like several, and the marker is kept
 * ahead of every other note wherever the shape cuts. Made-up firms and figures.
 */
describe("one finding nothing read could confirm is composed and never said without its marker (SXS2-P2-5)", () => {
  const finding =
    "Copywriting comes to $750.00 for 10 billable hours at $75.00 an hour, not 12 hours at $85.00, so the printed copywriting line is $270.00 too high.";
  // No count of its own in it: a gap with "two extra hours", the worker's own sum of 12 less 10, is
  // held by form and goes unsaid where no read states it (sc-fix).
  const longGap =
    "Whether the extra copywriting hours were approved in writing before the work was done, and the supplier's bank details";
  const report: WorkerReport = {
    claims: [{ text: finding, evidence: ["a1"] }],
    could_not_check: [longGap],
  };
  const agreement = [
    [
      "a1",
      "Copywriting: $75.00 an hour, at most 10 hours unless more are approved in writing.",
    ],
  ] as const;
  const marker =
    "I couldn't double-check this a second way, so take it as my best reading.";
  const asked =
    "What should I actually pay on this invoice, and by when, and what do I sort out first?";
  /**
   * What the hand-back said: this harness's own page request wants a finding that stood, which
   * none here did, and the words went before it was asked for.
   */
  async function saidOf(name: string, handed: WorkerReport) {
    // The finding the composed words leave out is read as extra (QY4), so the words go.
    out.restExtra = true;
    await researchJob(name, asked, agreement, handed).catch(
      (cause: unknown) => {
        if (!(cause instanceof ZodError)) throw cause;
      }
    );
    return out.results.at(-1) ?? "";
  }

  it("composes the one finding, and keeps its marker beside its page where the gap line will not fit too", async () => {
    out.composed =
      "Copywriting should be $750.00 for 10 hours at $75.00, not 12 hours at $85.00: the invoice's copywriting line is $270.00 too high.";
    const said = await saidOf("one-doubt-page", report);
    expect(out.composerAsked).toHaveLength(1);
    expect(said).toContain("Copywriting should be $750.00 for 10 hours");
    expect(said).toContain(marker);
    expect(said.split(marker)).toHaveLength(2);
    const sent = out.sends.at(-1);
    expect(sent?.bubbles?.length).toBeLessThanOrEqual(bubbleCap.bubbles);
    for (const bubble of sent?.bubbles ?? []) {
      expect(wordsShownIn(bubble)).toBeLessThanOrEqual(bubbleCap.bubbleWords);
    }
    // What the shape could not hold beside it is the page's: the gap, never the marker.
    expect(sent?.overflow).toContain("the supplier's bank details");
    expect(sent?.overflow ?? "").not.toContain("double-check");
  });

  it("keeps its marker beside a page of one bubble, taking the shape's second for it", async () => {
    out.composed =
      "Copywriting should be $750.00 for 10 hours at $75.00, not 12 hours at $85.00, so the invoice's copywriting line is $270.00 too high and needs fixing.";
    const said = await saidOf("one-doubt-page-one-bubble", {
      ...report,
      could_not_check: [],
    });
    expect(said).toContain("Copywriting should be $750.00 for 10 hours");
    expect(said).toContain(marker);
    const sent = out.sends.at(-1);
    expect(sent?.bubbles?.length).toBeLessThanOrEqual(bubbleCap.bubbles);
  });
});

/**
 * The step's cold check (SXS1-12): after a lead that says their pick, the composer's words were
 * kept from naming another only by a word list, so "Granola Business is the better fit" went out
 * under "My pick: Fireflies Pro.", while "That recommendation rests on ..." was dropped for a word.
 * It is read on the decision layer now, and only a clear no lets the words go.
 */
describe("no model picks apart from the settled pick, read on the decision layer (RPK5, SXS1-12)", () => {
  const apart =
    "Granola Business is the better fit for a 10-person team: it joins no call as a bot.";

  it("never says words the decision layer reads as recommending another option, beside its page", async () => {
    out.supports = new Set(runReport.claims.map(({ text }) => text));
    out.restExtra = true;
    out.readings = { recommends_another_option: 0.9 };
    out.composed = apart;
    const { said } = await researchJob(
      "apart-pick-false",
      runAsk,
      runPages,
      runReport
    );
    // The run's own pick leads with its reason again (the y2 fold-in, SXSF-1), and words the
    // decision layer reads as recommending another option never go after it.
    expect(said.split("\n")[0]).toBe(runLead);
    expect(said).not.toContain("better fit");
    // It was asked with the lines that went before the words, their pick among them, and the
    // words themselves.
    const asked = out.decided.find(({ ids }) =>
      ids.includes("recommends_another_option")
    );
    expect(asked?.input).toContain("My pick: Fireflies Pro.");
    expect(asked?.input).toContain(apart);
  });

  it("never says them beside its file, where the pick and its reason leave no words to compose", async () => {
    out.asFile = true;
    out.supports = new Set(runReport.claims.map(({ text }) => text));
    out.restExtra = true;
    out.readings = { recommends_another_option: 0.9 };
    out.composed = apart;
    const { said } = await researchJob(
      "apart-pick-true",
      runAsk,
      runPages,
      runReport
    );
    expect(said.split("\n")[0]).toBe(runLead);
    expect(out.composerAsked).toEqual([]);
    expect(said).not.toContain("better fit");
    // The reading beside a file, after a lead that names no pick, is held below (SXSF-2).
  });

  it.each([
    ["beside its page", false],
    ["beside its file", true],
  ])(
    "never says words the decision layer reads as recommending another option after a lead that names no pick (SXB2), %s",
    async (_where, asFile) => {
      out.asFile = asFile;
      out.supports = new Set(noPickReport.claims.map(({ text }) => text));
      out.restExtra = true;
      out.readings = { recommends_another_option: 0.9 };
      out.composed = apart;
      const { said } = await researchJob(
        `apart-${String(asFile)}`,
        runAsk,
        runPages,
        noPickReport
      );
      // A report whose pick no fact names (SXB2): what code settled is that none is named, and
      // words the decision layer reads as recommending an option still never go.
      expect(said.split("\n")[0]).toBe(noPickLine);
      expect(said).not.toContain("better fit");
      // It was asked with the lines that went before the words, the lead's among them, and the
      // words themselves.
      const asked = out.decided.find(({ ids }) =>
        ids.includes("recommends_another_option")
      );
      expect(asked?.input).toContain(noPickLine);
      expect(asked?.input).toContain(apart);
    }
  );

  it("never says them on a reading that did not come", async () => {
    out.supports = new Set(runReport.claims.map(({ text }) => text));
    out.restExtra = true;
    out.composed = apart;
    const { said } = await researchJob(
      "apart-unread",
      runAsk,
      runPages,
      runReport
    );
    expect(said).not.toContain("better fit");
  });

  it("reads the words through the screen first, and never says or judges words it held", async () => {
    const backs = "Fireflies keeps every recording for review.";
    out.supports = new Set(runReport.claims.map(({ text }) => text));
    out.restExtra = true;
    out.readings = { ...backsTheLead };
    out.composed = backs;
    out.verdict = "injected";
    const { said } = await researchJob(
      "held-words",
      runAsk,
      runPages,
      runReport
    );
    expect(out.screened.some((text) => text.includes(backs))).toBe(true);
    expect(said).not.toContain(backs);
    expect(
      out.decided.some(({ ids }) => ids.includes("recommends_another_option"))
    ).toBe(false);
  });

  // In e2e-tone's gate-1 run on 2026-11-28 the screen's five checks of the lead and the words took
  // 2,416 ms of the one 2.5 s they shared with the question, the question was cut 82 ms in, and
  // the words never went (SXR3I-69). A hosted check took as long as 3.9 s that day, and the
  // decision layer 2.2 s at most. The first case is that run's. In the second the screen runs past
  // the old 2.5 s, and the screen and the question together past the screen's own deadline, so
  // only a question timed from when it is asked lets the words go (SXR3I-76).
  it.each([
    [
      "inside the old 2.5 s",
      "apart-slow-inside",
      { screen: 2000, decide: 1000 },
    ],
    ["past the old 2.5 s", "apart-slow-past", { screen: 4500, decide: 2000 }],
  ] as const)(
    "says words that back the pick where their screen is slow, %s, since the question has a deadline of its own from when it is asked",
    async (_where, job, slow) => {
      const backs = "Fireflies keeps every recording for review.";
      out.supports = new Set(runReport.claims.map(({ text }) => text));
      out.restExtra = true;
      out.readings = { ...backsTheLead };
      out.composed = backs;
      out.slowScreen = { words: backs, ms: slow.screen };
      out.slowDecide = { id: "recommends_another_option", ms: slow.decide };
      const { said } = await researchJob(job, runAsk, runPages, runReport);
      expect(said.split("\n")[0]).toBe(runLead);
      expect(said).toContain(backs);
    },
    15_000
  );

  it.each([
    ["the question", { decide: 60_000 }, true],
    ["the screen of the words", { screen: 60_000 }, false],
  ] as const)(
    "never says them where %s runs past its own deadline (fails closed)",
    async (name, slow, asked) => {
      const backs = "Fireflies keeps every recording for review.";
      out.supports = new Set(runReport.claims.map(({ text }) => text));
      out.restExtra = true;
      out.readings = { ...backsTheLead };
      out.composed = backs;
      if ("screen" in slow) {
        out.slowScreen = { words: backs, ms: slow.screen };
      } else {
        out.slowDecide = { id: "recommends_another_option", ms: slow.decide };
      }
      const { said } = await onFakeClock(() =>
        researchJob(
          `apart-late-${name.replaceAll(" ", "-")}`,
          runAsk,
          runPages,
          runReport
        )
      );
      // The findings go after the lead as they stood, and the words never do.
      expect(said.split("\n")[0]).toBe(runLead);
      expect(said).not.toContain(backs);
      // Words the screen did not read in time are never put to the decision layer.
      expect(
        out.decided.some(({ ids }) => ids.includes("recommends_another_option"))
      ).toBe(asked);
    },
    15_000
  );

  it("says words that back the pick, whatever words they use", async () => {
    // The run's own word, which the word list took for a pick of their own.
    const backs =
      "That recommendation rests on auto-delete, which Fireflies keeps for Enterprise.";
    out.supports = new Set(runReport.claims.map(({ text }) => text));
    out.restExtra = true;
    out.readings = { ...backsTheLead };
    out.composed = backs;
    const { said } = await researchJob(
      "backs-lead",
      runAsk,
      runPages,
      runReport
    );
    expect(said).toContain(backs);
  });

  it("is never told to lead with an answer of its own after the lead", async () => {
    out.supports = new Set(runReport.claims.map(({ text }) => text));
    out.restExtra = true;
    out.readings = { ...backsTheLead };
    out.composed = "Fireflies keeps every recording.";
    await researchJob("told-after-lead", runAsk, runPages, runReport);
    expect(out.composerAsked).toHaveLength(1);
    expect(out.composerAsked[0]).not.toMatch(
      /Lead with the answer|the answer and why first|the answer first/u
    );
    expect(out.composerAsked[0]).toContain(
      "Their pick is said just before this"
    );
  });
});

/**
 * The y2 fold-in (decision SXSF-2; SXB2's open item): after a lead that names no pick, the composer
 * was told "Their pick is said just before this", so words written to back a pick nobody named
 * could go under "I haven't named a pick ...". The run's ask, with the pick resting on a fact that
 * does not name it, so none is named, and they asked for one.
 */
const noPickRunReport: WorkerReport = {
  ...runReport,
  pick: {
    choice: "Fireflies Pro",
    reason: "It keeps recordings and can delete them on a schedule.",
    rests_on: [0],
  },
};

describe("after a lead that names no pick, the words are told so and name none (the y2 fold-in)", () => {
  it.each([
    ["beside its page", false],
    ["beside its file", true],
  ])(
    "is told the lines before it name no pick, and never that a pick was said, %s",
    async (_where, asFile) => {
      out.asFile = asFile;
      out.supports = new Set(noPickRunReport.claims.map(({ text }) => text));
      out.restExtra = true;
      out.readings = { ...backsTheLead };
      out.composed = "Fireflies keeps every recording for review.";
      const { said } = await researchJob(
        `no-pick-${String(asFile)}`,
        runAsk,
        runPages,
        noPickRunReport
      );
      expect(said.split("\n").slice(0, 2)).toEqual([noPickLine, gapLine]);
      expect(out.composerAsked).toHaveLength(1);
      expect(out.composerAsked[0]).toContain(
        "The lines just before this name no pick: name none"
      );
      expect(out.composerAsked[0]).not.toContain(
        "Their pick is said just before this"
      );
      expect(said).toContain("Fireflies keeps every recording for review.");
    }
  );

  it("never says words the decision layer reads as recommending an option, beside its file", async () => {
    const backsOne =
      "That recommendation rests on auto-delete, which Fireflies keeps for Enterprise.";
    out.asFile = true;
    out.supports = new Set(noPickRunReport.claims.map(({ text }) => text));
    out.restExtra = true;
    out.readings = { recommends_another_option: 0.9 };
    out.composed = backsOne;
    const { said } = await researchJob(
      "no-pick-backs",
      runAsk,
      runPages,
      noPickRunReport
    );
    expect(said.split("\n")[0]).toBe(noPickLine);
    expect(said).not.toContain(backsOne);
    const asked = out.decided.find(({ ids }) =>
      ids.includes("recommends_another_option")
    );
    expect(asked?.input).toContain(noPickLine);
    expect(asked?.input).toContain(backsOne);
  });

  it("says nothing of a pick where none was asked, and names none", async () => {
    // The run's ask without its "Give me sources and a clear recommendation.": no pick asked.
    const unasked =
      "I need a proper deep dive: compare Granola, Otter and Fireflies as the meeting notetaker for a 10-person startup. Cover current pricing per seat, retention and training on our data, and integrations with Google Calendar, Slack and HubSpot.";
    out.supports = new Set(noPickRunReport.claims.map(({ text }) => text));
    out.restExtra = true;
    // The decision layer reads clearly that no one option was asked: their words alone never take
    // the line away (SXS2-P2-12, as round 2's lanes merged, SXR2I-1).
    out.readings = { ...backsTheLead, asks_for_one_option: 0.05 };
    out.composeTo = wordsUpTo;
    const { said, page } = await researchJob(
      "no-pick-unasked",
      unasked,
      runPages,
      noPickRunReport
    );
    expect(said).not.toContain("I haven't named a pick");
    expect(said).not.toContain("My pick");
    expect(JSON.stringify(page)).not.toContain("I haven't named a pick");
  });
});

/**
 * The step's cold check (decisions SXS2-P2-12, SXS2-P2-14), through the worker's real hand-back:
 * "I haven't named a pick" goes unsaid only where the decision layer reads clearly that they asked
 * for no one option, and then the words after the lead are held as after a pick; and a part the
 * worker marked as advice is its suggestion only where the decision layer reads it as asking what
 * to do. Made-up services and figures.
 */
describe("what they asked, read on the decision layer before the lead is settled (SXS2-P2-12, SXS2-P2-14)", () => {
  // A pick no fact under it names, so none settles (CZ5).
  const unbacked: WorkerReport = {
    ...kitReport,
    pick: {
      choice: "Harbour Box",
      reason: "It is the best value of the five.",
      rests_on: [0, 1, 2],
    },
  };
  const compareAsk =
    "Compare these five meal kits for four meals a week, side by side.";
  const recommends = "Little Harvest is the one to choose of the five.";

  it("holds the words after a pick nothing backs where they asked only to compare: no line, and no pick of a model's own", async () => {
    out.noPage = true;
    out.supports = new Set(kitClaims.map(({ text }) => text));
    out.readings = {
      asks_for_one_option: 0.05,
      recommends_another_option: 0.9,
    };
    out.composed = recommends;
    const { said } = await researchJob("held-pick", compareAsk, kits, unbacked);
    expect(said).not.toContain(noPickLine);
    expect(said).not.toContain(recommends);
    // Told to name none, in place of the words that say a pick went just before, and read for one.
    expect(out.composerAsked[0]).toContain(
      "Name no option as the one to choose, the best or the better fit."
    );
    expect(out.composerAsked[0]).not.toContain(
      "Their pick is said just before this"
    );
    expect(
      out.decided.some(({ ids }) => ids.includes("recommends_another_option"))
    ).toBe(true);
    expect(
      out.decided.find(({ ids }) => ids.includes("asks_for_one_option"))?.input
    ).toContain(compareAsk);
  });

  // Read clearly as asked, the line says the next thing we can do after it (STY17): a pick they
  // asked for never ends in a shrug. Unread, it is the line alone.
  it.each([
    ["unread", {}, noPickLine],
    [
      "read as asked",
      { asks_for_one_option: 0.8 },
      `${noPickLine} Tell me what matters most to you, or where else to read about them, and I'll choose.`,
    ],
  ] as const)(
    "keeps the line where the reading is %s",
    async (name, readings, line) => {
      out.noPage = true;
      out.supports = new Set(kitClaims.map(({ text }) => text));
      out.readings = { ...readings, ...backsTheLead };
      out.composed = "";
      const { said } = await researchJob(
        `kept-line-${name}`,
        "Wise or a bank transfer for the meal kit payments?",
        kits,
        unbacked
      );
      expect(said.split("\n")[0]).toBe(line);
    }
  );

  const prepPage = [
    [
      "m1",
      "Northlake Analytics would like to walk you through the renewal: 40 seats at $18 a seat, and the new export add-on.",
    ],
  ] as const;
  const prep: WorkerReport = {
    claims: [
      {
        text: "Northlake Analytics wants to discuss the renewal: 40 seats at $18 a seat, and a new export add-on.",
        evidence: ["m1"],
      },
    ],
    could_not_check: [],
    parts: [
      {
        asked: "What is the meeting about?",
        answer: "The renewal.",
        rests_on: [0],
      },
      {
        asked: "What should I ask?",
        answer: "Ask whether the $18 a seat holds for all 40 seats.",
        rests_on: [0],
        advice: true,
      },
    ],
  };
  const prepAsk =
    "Prep me for my Northlake Analytics meeting: what is it about, and what should I ask?";

  it("says a part marked as advice as the suggestion where the decision layer reads it as asking what to do, its words screened first (58)", async () => {
    out.noPage = true;
    out.supports = new Set(prep.claims.map(({ text }) => text));
    out.readings = { asks_what_to_do_1: 0.9, ...backsTheLead };
    const { said } = await researchJob("advice-read", prepAsk, prepPage, prep);
    expect(said).toContain(
      "What should I ask (my suggestion): Ask whether the $18 a seat holds for all 40 seats."
    );
    expect(
      out.screened.some((text) => text.includes("What should I ask?"))
    ).toBe(true);
  });

  it.each([
    ["is unread", "clean", {}],
    ["is of words the screen held", "injected", { asks_what_to_do_1: 0.9 }],
  ] as const)(
    "answers it from its facts where that reading %s",
    async (name, verdict, readings) => {
      out.noPage = true;
      out.supports = new Set(prep.claims.map(({ text }) => text));
      out.readings = { ...readings, ...backsTheLead };
      out.verdict = verdict;
      const { said } = await researchJob(
        `advice-${name.replaceAll(" ", "-")}`,
        prepAsk,
        prepPage,
        prep
      );
      expect(said).not.toContain("my suggestion");
      expect(said).toContain(
        "What should I ask: Northlake Analytics wants to discuss the renewal"
      );
    }
  );

  // A hosted check took as long as 3.9 s in the lanes on 2026-11-28, and the decision layer a
  // median 0.4 s (SXR3I-69): one 2.5 s for both cut the question whenever the screen was slow, and
  // the suggestion never went (58, SXR3I-68).
  it("says the suggestion where its screen is slow, since the question has a deadline of its own from when it is asked (58)", async () => {
    out.noPage = true;
    out.supports = new Set(prep.claims.map(({ text }) => text));
    out.readings = { asks_what_to_do_1: 0.9, ...backsTheLead };
    out.slowScreen = { words: "What should I ask?", ms: 2000 };
    out.slowDecide = { id: "asks_what_to_do_1", ms: 1000 };
    const { said } = await researchJob(
      "advice-slow-screen",
      prepAsk,
      prepPage,
      prep
    );
    expect(said).toContain(
      "What should I ask (my suggestion): Ask whether the $18 a seat holds for all 40 seats."
    );
  }, 15_000);

  it.each([
    ["the question", { decide: 60_000 }, true],
    ["the screen of its words", { screen: 60_000 }, false],
  ] as const)(
    "answers it from its facts where %s runs past its own deadline (fails closed)",
    async (name, slow, asked) => {
      out.noPage = true;
      out.supports = new Set(prep.claims.map(({ text }) => text));
      out.readings = { asks_what_to_do_1: 0.9, ...backsTheLead };
      if ("screen" in slow) {
        out.slowScreen = { words: "What should I ask?", ms: slow.screen };
      } else {
        out.slowDecide = { id: "asks_what_to_do_1", ms: slow.decide };
      }
      const { said } = await onFakeClock(() =>
        researchJob(
          `advice-late-${name.replaceAll(" ", "-")}`,
          prepAsk,
          prepPage,
          prep
        )
      );
      expect(said).not.toContain("my suggestion");
      expect(said).toContain(
        "What should I ask: Northlake Analytics wants to discuss the renewal"
      );
      // Words the screen did not read in time are never put to the decision layer.
      expect(
        out.decided.some(({ ids }) => ids.includes("asks_what_to_do_1"))
      ).toBe(asked);
    },
    15_000
  );
});
