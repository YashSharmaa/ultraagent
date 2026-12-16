/**
 * OWN5 and OWN4: a judgment comes back complete, in one message: the ranking,
 * each item with its figures and reason, what to skip, one caveat, the sources and one next step
 * through the account they use, with no file, no caption and no "Want the rest?"; a row of their
 * own records is said by our code's line, with the line that says what was read. On real SQL with
 * the real judge run and fan-in, its model stood in for at the port (the harness of
 * `answers-table.test.ts`). No composer answers but where a case gives the opener's words, which
 * then hold what it was handed. Made-up sectors, people and figures, on example domains.
 */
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
import { seedRegistry } from "@tests/helpers/prompts";
import {
  carefulAbout,
  carefulLines,
  carefulReasons,
} from "@tests/helpers/careful-reader";
import type * as LeadReadings from "@agent/lib/orchestration/lead-readings";
import type * as FigureReadings from "@agent/lib/orchestration/figure-readings";
import * as Database from "@db";
import { holdUnconfirmedFigures } from "@core/compute/figures";
import {
  coverageQuestionId,
  doneQuestionId,
  namesSourceQuestionId,
  relationQuestionId,
  steersQuestionId,
} from "@core/judge/questions";
import { parseBrief } from "@core/orchestration/brief";
import type { StoredBrief } from "@core/orchestration/brief";
import { workerKinds } from "@core/orchestration/kinds";
import type { EvidenceItem, WorkerReport } from "@core/orchestration/report";
import type { JsonObject } from "@core/control-plane/types";
import type { CompleteRequest, DecideRequest } from "@core/ports/llm";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  moveTask,
  readTask,
  saveEvidence,
  saveTaskReport,
} from "@db/services/tasks";
import { framedFromPerson } from "@core/control-plane/registry/framed";
import { storedOf } from "@core/control-plane/registry/pieces";

/** What the judge's model answers, by words of the claim or of the evidence it is shown. */
interface Model {
  readonly results: string[];
  supports: readonly string[];
  contradicts: readonly string[];
  /** Read as contradicted, at a chance below the 0.6 floor. */
  weaklyContradicts: readonly string[];
  /** Pages that tell the checker how to answer. */
  steers: readonly string[];
  /** Claims that say where they come from. */
  namesSource: readonly string[];
  /** Claims the judge never answers for. */
  late: readonly string[];
}
const model = vi.hoisted((): Model => ({
  results: [],
  supports: [],
  contradicts: [],
  weaklyContradicts: [],
  steers: [],
  namesSource: [],
  late: [],
}));

/** The judge's questions answered from `model`; any other question fails, as a model that is down. */
function decide(request: DecideRequest) {
  const shown = JSON.stringify(request.input);
  const has = (some: readonly string[]) =>
    some.some((words) => shown.includes(words));
  const answers = request.questions.map((question) => {
    switch (question.id) {
      case relationQuestionId: {
        if (has(model.late)) throw new Error("late");
        const [value, probability] = has(model.contradicts)
          ? ["contradicted", 0.95]
          : has(model.weaklyContradicts)
            ? ["contradicted", 0.55]
            : has(model.supports)
              ? ["supported", 0.95]
              : ["silent", 0.9];
        return {
          id: question.id,
          value,
          probability,
          options: { [value]: probability },
        };
      }
      case coverageQuestionId:
        return {
          id: question.id,
          value: "complete",
          probability: 0.95,
          options: { complete: 0.95 },
        };
      case steersQuestionId:
      case namesSourceQuestionId:
      case doneQuestionId: {
        const yes =
          question.id === steersQuestionId
            ? has(model.steers)
            : question.id === namesSourceQuestionId
              ? has(model.namesSource)
              : false;
        return { id: question.id, value: yes, probability: yes ? 0.95 : 0.03 };
      }
      default:
        throw new Error(`not a judge question: ${question.id}`);
    }
  });
  return Promise.resolve({
    answers,
    usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
  });
}

// The decision layer's reading of their own records' figures (OWN90, sb-fix-2), stood in for at
// its own boundary: since sb-fix-2 a kept claim is read too, and a careful reader reads each row
// of their records as its line says. This harness screens nothing.
// A test may name claims the reading does not read as stated (`figuresCut`), as a reading that
// cut them would.
const figuresCut = vi.hoisted(() => new Set<string>());
vi.mock("@agent/lib/orchestration/figure-readings", async (original) => ({
  ...(await original<object>()),
  figuresReadAsClaimed: async (
    ...[, claims]: Parameters<typeof FigureReadings.figuresReadAsClaimed>
  ) => new Set(claims.filter(({ text }) => !figuresCut.has(text))),
}));
// The decision layer's reading of which facts are about which option (OWN74, sb-fix-2), stood in
// for at its own boundary as a careful reader answers it: this harness screens nothing.
vi.mock("@agent/lib/orchestration/lead-readings", async (original) => ({
  ...(await original<object>()),
  aboutReading: async (
    ...[, pairs]: Parameters<typeof LeadReadings.aboutReading>
  ) => carefulAbout(pairs),
  // And of whether an option's reason states only what its lent facts say (sb-fix-3).
  reasonReading: async (
    ...[, reasons]: Parameters<typeof LeadReadings.reasonReading>
  ) => carefulReasons(reasons),
  // And of whether a line of ours states only what its facts say of each thing (sc-fix).
  lineReading: async (
    ...[, lines]: Parameters<typeof LeadReadings.lineReading>
  ) => carefulLines(lines),
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: {
    text: string;
    depth?: boolean;
    bubbles?: readonly string[];
    carrier?: unknown;
  }) => {
    model.results.push(input.text);
    delivered.push({
      depth: input.depth,
      bubbles: input.bubbles,
      carrier: input.carrier,
    });
    return { outcome: "sent" };
  },
}));
/** The opener's composer: the sentence it writes, where a case gives one, and what it was handed. */
interface Composer {
  opener: string | undefined;
  readonly asked: string[];
}
const composer = vi.hoisted((): Composer => ({ opener: undefined, asked: [] }));
const delivered = vi.hoisted(
  (): {
    depth?: boolean;
    bubbles?: readonly string[];
    carrier?: unknown;
  }[] => []
);
// Their accounts: an Outlook held through the connection they made (OWN8), and Gmail beside it
// where a case says so.
const theirs = vi.hoisted(() => ({ gmailToo: false }));
vi.mock("@agent/lib/work/providers", async () => {
  const { providersFrom } = await import("@core/work/providers");
  return {
    providersOf: async () =>
      providersFrom({
        accounts: theirs.gmailToo
          ? [
              {
                provider: "google",
                status: "active",
                abilities: ["mail.read", "mail.draft", "calendar.read"],
              },
            ]
          : [],
        heldOutlook: "active",
        microsoftFiles: false,
      }),
  };
});
// The page and the file are drawn from the same judged record this reads; their making is not
// what this holds. A row may say one was made beside the words, by its kind alone (JC1).
const madeBeside = vi.hoisted(() => new Map<"kind", "document" | "page">());
vi.mock("@agent/lib/documents/results", async (original) => ({
  ...(await original<object>()),
  prepareResultFile: async () => {
    const kind = madeBeside.get("kind");
    if (kind === undefined) return undefined;
    // SAFETY: only the kept file's kind is read on the way to the words, and its making is not
    // what this holds.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A kept file by its kind alone.
    return { row: { kind } } as never;
  },
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  const judged = {
    ...plane,
    markets: Object.fromEntries(
      Object.entries(plane.markets).map(([id, market]) => [
        id,
        { ...market, features: { ...market.features, judge: true } },
      ])
    ),
  };
  return {
    productionComposition: {
      // The real registry on its deployed seeds: the questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane: judged }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({
        llm: {
          decide,
          complete: (request: CompleteRequest) => {
            if (composer.opener === undefined) {
              return Promise.reject(new Error("no composer here"));
            }
            composer.asked.push(
              request.messages
                .flatMap(({ content }) =>
                  content.flatMap((part) =>
                    part.type === "text" ? [String(part.text)] : []
                  )
                )
                .join("\n")
            );
            return Promise.resolve({
              text: composer.opener,
              toolCalls: [],
              finishReason: "stop" as const,
              usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
            });
          },
          runtimeModel: () => Promise.reject(new Error("no composer here")),
        },
      }),
      telemetry: {
        metric: () => undefined,
        span: () => undefined,
        newTraceId: () => "0".repeat(32),
      },
      ledger: { require: async () => undefined, record: async () => undefined },
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { concludeWorker } = await import("@agent/lib/orchestration/outcome");
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
}, 120_000);
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  model.results.length = 0;
  delivered.length = 0;
  model.supports = [];
  model.contradicts = [];
  model.weaklyContradicts = [];
  model.steers = [];
  model.namesSource = [];
  model.late = [];
  madeBeside.clear();
  composer.opener = undefined;
  composer.asked.length = 0;
  theirs.gmailToo = false;
});

const page = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url: `https://${id}.example/`,
  text,
});

/** A job its worker has handed back with this report, its evidence on the record. */
async function handedBack(input: {
  readonly name: string;
  readonly kind: "research" | "code" | "connector";
  readonly request: string;
  readonly label: string;
  readonly evidence: readonly EvidenceItem[];
  readonly report: WorkerReport;
  /** Our reading of what they asked, as the job's row keeps it (OWN7). */
  readonly brief?: StoredBrief | undefined;
  /** The job stopped on this limit before its worker handed back, and nothing was judged. */
  readonly stopped?: "deadline" | undefined;
}) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `table-${input.name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `table-${input.name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-table-${input.name}`,
    userId: identity.userId,
    market: "dev",
  });
  const id = randomUUID();
  const spec = workerKinds[input.kind];
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-${input.name}`,
    kind: input.kind,
    label: input.label,
    request: input.request,
    // Their own words, as a job of theirs keeps them (sb-fix-3: what the figure checks read).
    asked: storedOf([{ framed: framedFromPerson(input.request) }]),
    assignment: input.request,
    derivedBrief: input.brief,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  await saveEvidence(database, { taskId: id, items: [...input.evidence] });
  await moveTask(database, { taskId: id, to: "running", now: Date.now() });
  if (input.stopped === undefined) {
    const report =
      input.kind === "code"
        ? holdUnconfirmedFigures(input.report, input.evidence).report
        : input.report;
    await saveTaskReport(database, { taskId: id, report });
    await concludeWorker(id, { canContinue: false });
  } else {
    await moveTask(database, {
      taskId: id,
      to: "failed",
      stopReason: input.stopped,
      now: Date.now(),
    });
    await deliverIfFinished(id);
  }
  const task = await readTask(database, id);
  return {
    said: model.results.join("\n"),
    messages: model.results.length,
    record: [...(task?.judged?.kept ?? []), ...(task?.judged?.hedged ?? [])],
  };
}

/** The sectors a market question ranks, from public pages: four stood, one to skip. */
const sectorFacts = [
  "Disability support providers grew 14% to 21,400 in 2025.",
  "Aged care has 2,700 approved providers, most with no booking system.",
  "There are 60,000 charities that employ staff.",
  "Childcare services number 9,100.",
  "Brightside already sells rostering to allied health clinics.",
];

/** A market question's job, ranked and handed back, under its own name. */
function sectorsJob(name: string) {
  model.supports = sectorFacts.map((fact) => fact.slice(0, 30));
  return handedBack({
    name,
    kind: "research",
    label: "Sectors",
    request:
      "Explore the market: which industries in Australia is nobody catering to that our value prop clearly handles? Low hanging fruit only.",
    evidence: sectorFacts.map((fact, at) => page(`p${String(at)}`, fact)),
    report: {
      claims: sectorFacts.map((text, at) => ({
        text,
        evidence: [`p${String(at)}`],
      })),
      could_not_check: ["whether you already have clients there"],
      ranking: {
        items: [
          {
            option: "Disability support providers",
            reason: "Strongest fit: providers grew 14% to 21,400 in 2025.",
            rests_on: [0],
          },
          {
            option: "Aged care",
            reason: "2,700 approved providers, most with no booking system.",
            rests_on: [1],
          },
          {
            option: "charities",
            reason: "60,000 of them employ staff.",
            rests_on: [2],
          },
          {
            option: "Childcare services",
            reason: "9,100 services to reach.",
            rests_on: [3],
          },
        ],
        skip: {
          option: "allied health clinics",
          reason: "Brightside already sells rostering there.",
          rests_on: [4],
        },
        next: { kind: "target_list", detail: "20 to 30 named providers" },
      },
    },
  });
}

/** A records read kept on the job's record, as `agent/tools/tally.ts` keeps one. */
function recordsItem(
  read: JsonObject,
  rows: readonly { readonly row: string; readonly line: string }[]
): EvidenceItem {
  return {
    id: "rec-1",
    kind: "connector",
    source: "connector_records",
    text: JSON.stringify({ read, rows }),
  };
}

/** A row's line as our code writes it for one made-up person. */
function lineOf(name: string, domain: string, threads: number) {
  return `${name} (${domain}): ${String(threads)} email threads before 1 June 2026 and none since; your last mail to them is dated 2 January 2026.`;
}

describe("a judgment, complete in one message (OWN4, OWN5)", () => {
  it("ranks four sectors with a figure and a reason each, skips one, gives a caveat, sources and the next step, in one message", async () => {
    const result = await sectorsJob("sectors");
    expect(result.messages).toBe(1);
    const lines = result.said.split("\n");
    expect(lines).toEqual(
      expect.arrayContaining([
        "Where I'd start, best first:",
        "1. Disability support providers: Strongest fit: providers grew 14% to 21,400 in 2025.",
        "2. Aged care: 2,700 approved providers, most with no booking system.",
        "I'd skip allied health clinics: Brightside already sells rostering there.",
        "One thing I couldn't see: whether you already have clients there",
        "Want me to build a target list next: 20 to 30 named providers?",
      ])
    );
    expect(result.said).toMatch(/^Sources: https:\/\/p0\.example\//mu);
    expect(result.said).not.toContain("I haven't named a pick");
    expect(result.said).not.toContain("I couldn't find out:");
    expect(result.said).not.toContain("Want the rest?");
    expect(result.said).not.toMatch(/Google Drive|Gmail/u);
    expect(delivered[0]).toMatchObject({
      depth: true,
      bubbles: undefined,
      carrier: undefined,
    });
  });

  it("opens with a sentence from their words and our counts alone, and drops one that names what nothing holds", async () => {
    composer.opener =
      "Here's where I'd start, best first, and the one I'd skip.";
    const opened = await sectorsJob("opened");
    expect(opened.said.startsWith(`${composer.opener}\n`)).toBe(true);
    expect(composer.asked).toHaveLength(1);
    const asked = composer.asked[0] ?? "";
    expect(asked).toContain(
      "which industries in Australia is nobody catering to"
    );
    expect(asked).toMatch(
      /\b4 options ranked best first, 0 people or things from their own records listed in our code's order \(no best or worst among them\), 1 to skip\b/u
    );
    // No line of the answer reaches the opener's model: no option, figure, finding or source.
    for (const said of [
      "Disability support",
      "21,400",
      "Brightside",
      "p0.example",
      "Where I'd start",
    ]) {
      expect(asked).not.toContain(said);
    }
    composer.opener = "Start with Harbourview Care, then the rest.";
    model.results.length = 0;
    const dropped = await sectorsJob("dropped");
    expect(dropped.said).not.toContain("Harbourview");
    expect(dropped.messages).toBe(1);
  });

  it("says each row of their records by our code's line, the read's own line, and offers notes through their Outlook", async () => {
    const rows = [
      { row: "m1.1", line: lineOf("Avery Quill", "lumen-dental.example", 17) },
      {
        row: "m1.2",
        line: lineOf("Cass Holloway", "harbor-freight.example", 12),
      },
      { row: "m1.3", line: lineOf("Ena Marsh", "kestrel-labs.example", 9) },
    ];
    const read = {
      source: "mail",
      provider: "microsoft",
      via: "held",
      account: "Outlook",
      not_read: [],
      held_by: { provider: "microsoft", via: "held", name: "Outlook" },
      line: "From your Outlook: 640 messages you wrote and 862 that came in, 3 March 2025 to today. Left out: 6 at your own domain and 25 who only wrote to you.",
    };
    const result = await handedBack({
      name: "quiet",
      kind: "connector",
      label: "Quiet clients",
      request:
        "Who have I not messaged in a while? I'm looking for growth opportunities.",
      evidence: [
        {
          id: "rec-1",
          kind: "connector",
          source: "connector_records",
          text: JSON.stringify({ read, rows }),
        },
      ],
      report: {
        claims: rows.map(({ line }) => ({ text: line, evidence: ["rec-1"] })),
        could_not_check: [],
        ranking: {
          items: rows.map(({ row }, at) => ({
            row,
            reason: at === 0 ? "The busiest before June." : "Worth a catch-up.",
            rests_on: [at],
          })),
          next: { kind: "draft_mail", detail: "short catch-up notes" },
        },
      },
    });
    expect(result.messages).toBe(1);
    expect(result.said).toContain(
      `1. ${rows[0]?.line ?? ""} The busiest before June.`
    );
    expect(result.said).toContain(read.line);
    expect(result.said).toContain(
      "Want me to draft short notes to the top 3 in your Outlook? Nothing goes until you say so."
    );
    expect(result.said).not.toMatch(/couldn't back up|A link or file/u);
    expect(delivered[0]?.depth).toBe(true);
  });

  // QCN5, QCN4: a person with no name in their mail is said by their
  // address, and a thread's subject in its own person's line, each said whole in the answer.
  it("says a person by their address where their mail shows no name, and a thread's subject, whole in the answer", async () => {
    const rows = [
      {
        row: "m1.1",
        line: "kiran.d@mail.example: 1 email thread; your mail of 13 November 2026 has had no answer from them; about “Flat deposit”.",
      },
      {
        row: "m1.2",
        line: "Asha Iyer (clinic.example): 1 email thread; their mail of 20 November 2026 still has no answer from you; their last mail to you is dated 20 November 2026; about “Documents for the claim”.",
      },
    ];
    const read = {
      source: "mail",
      provider: "google",
      via: "grant",
      account: "Gmail",
      not_read: [],
      held_by: { provider: "google", via: "grant", name: "Gmail" },
      line: "From your Gmail: 11 messages you wrote and 637 that came in, 2 September 2026 to today. Gone quiet for 7 days or more: 41 wrote to you and have no answer from you (38 of them you have never written to) and 3 have not answered your last mail.",
    };
    const result = await handedBack({
      name: "quiet-names",
      kind: "connector",
      label: "Gone quiet",
      request: "Who have I gone quiet with in the last three months?",
      evidence: [
        {
          id: "rec-1",
          kind: "connector",
          source: "connector_records",
          text: JSON.stringify({ read, rows }),
        },
      ],
      report: {
        claims: rows.map(({ line }) => ({ text: line, evidence: ["rec-1"] })),
        could_not_check: [],
        ranking: {
          items: rows.map(({ row }, at) => ({
            row,
            reason: at === 0 ? "The last word was yours." : "Waiting on you.",
            rests_on: [at],
          })),
          next: { kind: "draft_mail", detail: "a short note to each" },
        },
      },
    });
    expect(result.messages).toBe(1);
    for (const { line } of rows) expect(result.said).toContain(line);
    expect(result.said).toContain(read.line);
    expect(result.said).not.toMatch(/someone at/iu);
  });

  it("says the read and that nothing matched, never a link or a file, where their records answered nothing", async () => {
    const read = {
      source: "mail",
      provider: "microsoft",
      via: "held",
      account: "Outlook",
      not_read: [],
      held_by: { provider: "microsoft", via: "held", name: "Outlook" },
      line: "From your Outlook: 12 messages you wrote and 30 that came in, 1 October 2026 to today.",
    };
    const result = await handedBack({
      name: "none-matched",
      kind: "connector",
      label: "Bank contacts",
      request: "Who at a bank have I emailed this month?",
      evidence: [
        {
          id: "rec-1",
          kind: "connector",
          source: "connector_records",
          text: JSON.stringify({ read, rows: [] }),
        },
      ],
      report: { claims: [], could_not_check: [] },
    });
    expect(result.said).toContain(read.line);
    expect(result.said).toContain("Nothing in it matched what you asked.");
    expect(result.said).not.toMatch(/A link or file to work from/u);
  });

  it("names the one step a held connection lacks, from the read's own record", async () => {
    const read = {
      source: "contacts",
      provider: null,
      via: null,
      account: "",
      not_read: ["contacts"],
      held_by: { provider: "microsoft", via: "held", name: "Outlook" },
      line: "",
    };
    const result = await handedBack({
      name: "no-contacts",
      kind: "connector",
      label: "Mining contacts",
      request: "Who do I know in mining or resources?",
      evidence: [
        {
          id: "rec-1",
          kind: "connector",
          source: "connector_records",
          text: JSON.stringify({ read, rows: [] }),
        },
      ],
      report: { claims: [], could_not_check: [] },
    });
    expect(result.said).toBe(
      "This connection reaches your Outlook mail and calendar only, so I couldn't open your contacts. Send me the names, or connect Outlook directly."
    );
  });

  // The cold check of the round: of three asks, the contacts' step alone was said, and the two
  // other asks went with no word (OWN77).
  it("says the asks it found nothing on beside the one step a connection lacks, never dropping them", async () => {
    const read = {
      source: "contacts",
      provider: "microsoft",
      via: "ours",
      account: "Outlook",
      not_read: ["contacts"],
      held_by: { provider: "microsoft", via: "ours", name: "Outlook" },
      line: "",
    };
    const asks = [
      "what your team said about the launch on Teams",
      "whether the launch deck is in your OneDrive",
    ];
    const result = await handedBack({
      name: "three-asks",
      kind: "connector",
      label: "Launch",
      request:
        "what did my team say on teams, is the launch deck in my onedrive, and tom's number in my outlook contacts?",
      evidence: [
        {
          id: "rec-1",
          kind: "connector",
          source: "connector_records",
          text: JSON.stringify({ read, rows: [] }),
        },
      ],
      report: { claims: [], could_not_check: asks },
    });
    expect(result.said).toMatch(/contacts/u);
    for (const ask of asks) expect(result.said).toContain(ask);
  });

  // The step's cold checks, each a line code does not know said as if it did.
  const heldRead = {
    source: "mail",
    provider: "microsoft",
    via: "held",
    account: "Outlook",
    not_read: [],
    held_by: { provider: "microsoft", via: "held", name: "Outlook" },
    line: "From your Outlook: 640 messages you wrote and 862 that came in, 3 March 2025 to today.",
  };
  const heldRows = [
    { row: "m1.1", line: lineOf("Avery Quill", "lumen-dental.example", 17) },
    {
      row: "m1.2",
      line: lineOf("Cass Holloway", "harbor-freight.example", 12),
    },
    { row: "m1.3", line: lineOf("Ena Marsh", "kestrel-labs.example", 9) },
  ];

  it("says a job that read their mail and then ran out of time ran out of time, never that nothing matched", async () => {
    const result = await handedBack({
      name: "broke-after-reading",
      kind: "connector",
      label: "Quiet clients",
      request: "Who have I not messaged in a while?",
      evidence: [recordsItem(heldRead, heldRows)],
      report: { claims: [], could_not_check: [] },
      stopped: "deadline",
    });
    expect(result.said).not.toContain("Nothing in it matched");
    expect(result.said).toContain("ran out of time");
  });

  it("says rows were read and nothing said of them could be stood behind, never that nothing matched", async () => {
    model.contradicts = ["went quiet in June after the merger"];
    const result = await handedBack({
      name: "dropped-claims",
      kind: "connector",
      label: "Quiet clients",
      request: "Who have I not messaged in a while?",
      evidence: [recordsItem(heldRead, heldRows)],
      report: {
        claims: [
          {
            text: "Avery Quill went quiet in June after the merger.",
            evidence: ["rec-1"],
          },
        ],
        could_not_check: [],
      },
    });
    expect(result.said).not.toContain("Nothing in it matched");
    expect(result.said).toContain(heldRead.line);
    expect(result.said).toContain(
      "I couldn't stand behind anything I found in it, so I won't guess."
    );
    expect(result.said).not.toMatch(/A link or file to work from/u);
  });

  it("says their connection needs signing in again, where its sign-in lapsed, never 'no mailbox is connected' or 'a link or file'", async () => {
    const cases: readonly (readonly [string, JsonObject])[] = [
      ["refused-at-read", { ...heldRead, line: "", failed: "lapsed" }],
      [
        "lapsed-holder",
        {
          ...heldRead,
          provider: null,
          via: null,
          line: "",
          not_read: ["mail"],
          lapsed: "Outlook",
        },
      ],
    ];
    for (const [name, read] of cases) {
      model.results.length = 0;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One job at a time, each its own.
      const result = await handedBack({
        name,
        kind: "connector",
        label: "Quiet clients",
        request: "Who have I not messaged in a while?",
        evidence: [recordsItem(read, [])],
        report: { claims: [], could_not_check: [] },
      });
      expect(result.said).toBe(
        "Your Outlook connection needs signing in again, so I couldn't read it. Connect it again and I'll read it."
      );
    }
  });

  it("offers notes through the account the ranked rows were read from, though they have Gmail too", async () => {
    theirs.gmailToo = true;
    const result = await handedBack({
      name: "two-mailboxes",
      kind: "connector",
      label: "Quiet clients",
      request: "Who have I not messaged in a while?",
      evidence: [recordsItem(heldRead, heldRows)],
      report: {
        claims: heldRows.map(({ line }) => ({
          text: line,
          evidence: ["rec-1"],
        })),
        could_not_check: [],
        ranking: {
          items: heldRows.map(({ row }, at) => ({
            row,
            reason: "Worth a catch-up.",
            rests_on: [at],
          })),
          next: { kind: "draft_mail", detail: "short catch-up notes" },
        },
      },
    });
    expect(result.said).toContain(
      "Want me to draft short notes to the top 3 in your Outlook? Nothing goes until you say so."
    );
    expect(result.said).not.toContain("in your Gmail");
  });

  it("answers in full a research job read as an analysis, though its worker ranked nothing", async () => {
    model.supports = sectorFacts.map((fact) => fact.slice(0, 30));
    const result = await handedBack({
      name: "analysis-no-ranking",
      kind: "research",
      label: "Sectors",
      request: "Explore the market for us in Australia.",
      evidence: sectorFacts.map((fact, at) => page(`p${String(at)}`, fact)),
      report: {
        claims: sectorFacts.map((text, at) => ({
          text,
          evidence: [`p${String(at)}`],
        })),
        could_not_check: [],
      },
      brief: parseBrief(
        { answer: "list", depth: "analysis" },
        { connected: undefined, depth: false }
      ),
    });
    expect(delivered.at(-1)).toMatchObject({ depth: true, carrier: undefined });
    for (const fact of sectorFacts) expect(result.said).toContain(fact);
  });
});

/**
 * QCN43, on a made-up inbox, from the worker's hand-back to the words said: the count listed ten
 * of the seventeen its line counted gone quiet, the worker gave one
 * listed row a reason and handed back a finding about another listed row from the one thread of
 * it it read. The answer names all ten in the count's order with the reasoned row first, says the
 * seven more its line counts right under them, says the finding under its own row and nowhere
 * else, and tells the opener ten listed rows, never options ranked best first.
 */
describe("the count's list said whole, and everyone it counts (QCN43)", () => {
  it("names every listed row, the reasoned one first, says how many more the line counts, and the finding under its row", async () => {
    const { withRecordClaims } = await import("@core/records/hand-back");
    const names = [
      "Tara Quinn",
      "Felix Ng",
      "Noor Aziz",
      "Iris Vale",
      "Omar Haddad",
      "Wen Li",
      "Lea Wong",
      "Sam Ortiz",
      "Ana Costa",
      "Ben Kato",
      "Asha Iyer",
      "Ravi Menon",
      "Lena Fox",
      "Omar Said",
      "Mei Chan",
      "Jonas Berg",
      "Kai Moss",
      "Uma Rao",
      "Zed Park",
    ];
    const rows = names.map((name, at) => {
      const row = `m1.${String(at + 1)}`;
      const line = `${name} (p${String(at)}.example): 1 email thread; your mail of ${String(1 + at)} November 2026 has had no answer from them.`;
      return at < 10
        ? { row, line, thread: `thread-${String(at + 1)}` }
        : { row, line };
    });
    const line =
      "From your Gmail: 40 messages you wrote and 900 that came in, 3 September 2026 to 3 December 2026. Gone quiet for 7 days or more: 12 wrote to you and have no answer from you (12 of them you have never written to) and 5 have not answered your last mail.";
    const count = recordsItem(
      {
        source: "mail",
        provider: "google",
        via: "grant",
        account: "Gmail",
        not_read: [],
        line,
        quiet: { owed: 12, unanswered: 5, first_time: 12, days: 7 },
        listed: rows.slice(0, 10).map(({ row }) => row),
        gone_quiet: rows.slice(0, 17).map(({ row }) => row),
      },
      rows
    );
    const finding =
      "Their email was a cold recruiting pitch, not a follow-up to an existing conversation.";
    const threadRead: EvidenceItem = {
      id: "thr-6",
      kind: "connector",
      source: "connector_read",
      text: JSON.stringify({ thread: { id: "thread-6", messages: [] } }),
    };
    model.supports = [finding.slice(0, 30)];
    composer.opener = "Here are the people you've gone quiet with.";
    const result = await handedBack({
      name: "quiet-list",
      kind: "connector",
      label: "Gone quiet",
      request: "Who have I gone quiet with in the last three months?",
      evidence: [count, threadRead],
      report: withRecordClaims(
        {
          claims: [{ text: finding, evidence: ["thr-6"] }],
          could_not_check: [],
          ranking: {
            items: [
              {
                row: "m1.4",
                reason: "You followed up and heard nothing back.",
                rests_on: [],
              },
            ],
          },
        },
        [count, threadRead]
      ),
    });
    expect(result.messages).toBe(1);
    const said = result.said.split("\n");
    const numbered = said.filter((one) => /^\d+\. /u.test(one));
    // All ten, in the count's order, the reasoned one first.
    const order = [3, 0, 1, 2, 4, 5, 6, 7, 8, 9];
    expect(numbered).toHaveLength(10);
    for (const [at, row] of order.entries()) {
      expect(
        numbered[at]?.startsWith(`${String(at + 1)}. ${rows[row]?.line ?? ""}`)
      ).toBe(true);
    }
    // Headed as the count's list, never "best first".
    expect(said[said.indexOf(numbered[0] ?? "") - 1]).toBe(
      "Who has gone quiet:"
    );
    expect(result.said).not.toContain("best first");
    // The seven more the line counts, right under the list: ten named and seven more are its 17.
    const last = said.indexOf(numbered.at(-1) ?? "");
    expect(said[last + 1]).toBe("And 7 more.");
    expect(result.said).toContain(line);
    // The finding is said under its own row only, never as a sentence of its own beside the list.
    expect(said.filter((one) => one.includes("cold recruiting pitch"))).toEqual(
      [`6. ${rows[5]?.line ?? ""} ${finding}`]
    );
    // The opener is told ten listed rows of their records, and no option ranked best first.
    expect(composer.asked[0]).toMatch(
      /\b0 options ranked best first, 10 people or things from their own records listed\b/u
    );
  });
});

/**
 * The cold check of QCN43 to QCN47: a listed row whose line did not stand (here the figures
 * reading's) is never said by the worker's finding under it, and the names said plus the more
 * said under them are still the line's count.
 */
describe("the count's list when a row's line does not stand (QCN47)", () => {
  it("says no finding as a row's line, and counts the row that went in the more", async () => {
    const { withRecordClaims } = await import("@core/records/hand-back");
    const rows = Array.from({ length: 12 }, (_, at) => ({
      row: `m1.${String(at + 1)}`,
      line: `Person ${String(at + 1)} (q${String(at)}.example): 1 email thread; your mail of ${String(1 + at)} November 2026 has had no answer from them.`,
      thread: `thread-${String(at + 1)}`,
    }));
    const line =
      "From your Gmail: 30 messages you wrote and 400 that came in, 3 September 2026 to 3 December 2026. Gone quiet for 7 days or more: 4 wrote to you and have no answer from you (4 of them you have never written to) and 8 have not answered your last mail.";
    const count = recordsItem(
      {
        source: "mail",
        provider: "google",
        via: "grant",
        account: "Gmail",
        not_read: [],
        line,
        quiet: { owed: 4, unanswered: 8, first_time: 4, days: 7 },
        listed: rows.slice(0, 10).map(({ row }) => row),
        gone_quiet: rows.map(({ row }) => row),
      },
      rows
    );
    const finding = "Their last mail asked for the signed form by Friday.";
    const threadRead: EvidenceItem = {
      id: "thr-3",
      kind: "connector",
      source: "connector_read",
      text: JSON.stringify({ thread: { id: "thread-3", messages: [] } }),
    };
    model.supports = [finding.slice(0, 30)];
    composer.opener = "Here are the people you've gone quiet with.";
    figuresCut.clear();
    figuresCut.add(rows[2]?.line ?? "");
    try {
      const result = await handedBack({
        name: "quiet-cut",
        kind: "connector",
        label: "Gone quiet",
        request: "Who have I gone quiet with in the last three months?",
        evidence: [count, threadRead],
        report: withRecordClaims(
          {
            claims: [{ text: finding, evidence: ["rec-1", "thr-3"] }],
            could_not_check: [],
          },
          [count, threadRead]
        ),
      });
      const said = result.said.split("\n");
      const numbered = said.filter((one) => /^\d+\. /u.test(one));
      expect(numbered).toHaveLength(9);
      expect(numbered.some((one) => one.includes(rows[2]?.line ?? "?"))).toBe(
        false
      );
      expect(numbered.some((one) => one.includes(finding))).toBe(false);
      // Nine named and three more: the line's twelve.
      expect(said[said.indexOf(numbered.at(-1) ?? "") + 1]).toBe("And 3 more.");
    } finally {
      figuresCut.clear();
    }
  });
});

/**
 * The cold check of QCN43 to QCN47: the real worker counted the same Gmail three times and its
 * third count could not be read; the answer, read from that Gmail, ended "I couldn't read your
 * Gmail just now". A count that could not be read beside one of the same account that was is no
 * gap; one alone, or of another account, still says it.
 */
describe("a count that could not be read beside one of the same account that was (QCN47)", () => {
  const gmail = {
    source: "mail",
    provider: "google",
    via: "grant",
    account: "Gmail",
    not_read: [],
  };
  const rows = [
    {
      row: "m1.1",
      line: "Tara Quinn (quiet0.example): 1 email thread; your mail of 18 November 2026 has had no answer from them.",
    },
  ];
  const failedCount = (id: string, account: string): EvidenceItem => ({
    ...recordsItem({ ...gmail, account, line: "", failed: "unavailable" }, []),
    id,
  });
  const ask = async (name: string, evidence: readonly EvidenceItem[]) => {
    const { withRecordClaims } = await import("@core/records/hand-back");
    composer.opener = "Here is who has gone quiet.";
    return handedBack({
      name,
      kind: "connector",
      label: "Gone quiet",
      request: "Who have I gone quiet with in the last three months?",
      evidence,
      report: withRecordClaims({ claims: [], could_not_check: [] }, evidence),
    });
  };
  const read = recordsItem(
    {
      ...gmail,
      line: "From your Gmail: 60 messages you wrote and 617 that came in, 2 November 2026 to 3 December 2026. Gone quiet for 7 days or more: 1 has not answered your last mail.",
      quiet: { owed: 0, unanswered: 1, first_time: 0, days: 7 },
      listed: ["m1.1"],
      gone_quiet: ["m1.1"],
    },
    rows
  );

  it("says no 'couldn't read' under an answer read from the same Gmail", async () => {
    const result = await ask("again-failed", [
      read,
      failedCount("rec-2", "Gmail"),
    ]);
    expect(result.said).toContain("Tara Quinn");
    expect(result.said).not.toMatch(/couldn't read your Gmail/u);
  });

  it("still says it where another account could not be read", async () => {
    const result = await ask("other-failed", [
      read,
      failedCount("rec-2", "Outlook"),
    ]);
    expect(result.said).toMatch(/couldn't read your Outlook just now/u);
  });
});
