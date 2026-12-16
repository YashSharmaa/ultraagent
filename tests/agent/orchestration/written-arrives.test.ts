/**
 * What a job wrote for them arrives, on real SQL (PGlite with the tree's migrations), through the
 * real `concludeWorker` and the real fan-in, as the cold check of the written-work round found it
 * did not (decisions RSA111 to RSA115): a retry that hands back no written work of its own carries
 * the first pass's, as stood claims are carried (M4); a line left out of the draft is said once (M1);
 * a draft the exit check or the screen held back is said to be held, never dropped unsaid (L).
 *
 * The judge is stood in for at its own boundary, as `retry-keeps-stood.test.ts` stands in for it,
 * and so are the two decision-layer readings of the written work, whose live numbers
 * `tests/agent/orchestration/written-measure.test.ts` replays. Made-up banks and figures.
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
import * as Database from "@db";
import type * as LeadReadings from "@agent/lib/orchestration/lead-readings";
import { decideOutcome } from "@core/judge/verdict";
import { framedFromModel } from "@core/control-plane/registry/framed";
import { seedPrompts } from "@tests/helpers/prompts";
import type { ClaimJudgment } from "@core/judge/verdict";
import { workerKinds } from "@core/orchestration/kinds";
import { armsCounted } from "@config/settings";
import { mintScreened } from "@core/content-screen/outside";
import { writtenLinesInvent } from "@core/judge/lead-asks";
import { writtenKey } from "@core/orchestration/pick";
import type { LineToAsk } from "@core/orchestration/pick";
import type { WorkerClaim, WorkerReport } from "@core/orchestration/report";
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
import type { TaskRow } from "@db/services/tasks";

interface Heard {
  readonly results: string[];
  supports: ReadonlySet<string>;
  /** Claims the judge finds wrong. */
  refutes: ReadonlySet<string>;
  /** The written pieces the screen did not pass, by their place. */
  screenHeld: ReadonlySet<number>;
  /** Written lines the decision layer reads clearly as stating what no fact states. */
  invents: ReadonlySet<string>;
  /** Written lines the decision layer gave no reading of (RSA119), or every line where `all`. */
  unread: ReadonlySet<string> | "all";
  /** Words the exit check reads as explained by a page that steers, where set. */
  steeredWords: string | undefined;
  /**
   * Where set, the line question is asked for real (`writtenLinesInvent`) of a port that names
   * this arm as the one that answered, as the gate's port does: a clear yes (0.99) for a line in
   * `invents`, a clear no (0.05) for any other (RSA126).
   */
  answeredBy: string | undefined;
}
const out = vi.hoisted((): Heard => ({
  results: [],
  supports: new Set(),
  refutes: new Set(),
  screenHeld: new Set(),
  invents: new Set(),
  unread: new Set(),
  steeredWords: undefined,
  answeredBy: undefined,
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
vi.mock("@agent/lib/orchestration/judge", () => ({
  judgeResult: async (input: {
    readonly claims: readonly WorkerClaim[];
    readonly mayRetry: boolean;
    readonly stood?: ReadonlySet<WorkerClaim>;
  }) => {
    const judgments = input.claims.map((claim): ClaimJudgment => ({
      claim,
      state: out.supports.has(claim.text)
        ? "supported"
        : out.refutes.has(claim.text)
          ? "contradicted"
          : claim.text.includes("https://")
            ? "blocked"
            : "silent",
    }));
    return decideOutcome({
      prompts: seedPrompts,
      judgments: judgments.map((judged) =>
        Object.assign({ said: framedFromModel(judged.claim.text) }, judged)
      ),
      coverage: "complete",
      mayRetry: input.mayRetry,
      stood: input.stood,
    });
  },
}));
// The two readings of the written work, stood in for at their boundary: every piece the screen
// passed is delivered (no clear no), and a line is cut only where it is read as inventing.
vi.mock("@agent/lib/orchestration/lead-readings", async (importOriginal) => {
  const real = await importOriginal<typeof LeadReadings>();
  return {
    ...real,
    writtenReading: async (_task: TaskRow, report: WorkerReport) => {
      const every = (report.written ?? []).map((_, at) => at);
      return {
        deliver: new Set(every.filter((at) => !out.screenHeld.has(at))),
        held: new Set(every.filter((at) => out.screenHeld.has(at))),
      };
    },
    writtenLineReading: async (_task: TaskRow, toAsk: readonly LineToAsk[]) => {
      const arm = out.answeredBy;
      if (arm !== undefined) return readOnArm(toAsk, arm);
      const read = toAsk.filter(
        (each) => out.unread !== "all" && !out.unread.has(each.line)
      );
      return {
        cut: new Set(
          read.flatMap((each) =>
            out.invents.has(each.line)
              ? [writtenKey(each.line, each.facts)]
              : []
          )
        ),
        answered: new Set(
          read.map((each) => writtenKey(each.line, each.facts))
        ),
      };
    },
  };
});
// The exit check stood in for, as the judge is (its steering verdicts are the judge's run's): no
// read steers, but where a test names words a steering page explains (RSA81).
vi.mock("@agent/lib/orchestration/exit", () => ({
  exitResult: async (input: {
    readonly pieces: readonly string[];
  }): Promise<ReadonlySet<string>> => {
    const words = out.steeredWords;
    return words === undefined
      ? new Set()
      : new Set(input.pieces.filter((piece) => piece.includes(words)));
  },
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  const { seedSnapshot } =
    await import("@core/control-plane/registry/snapshot");
  const { promptSeeds } = await import("@config/prompts/seeds");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      // The deployed seeds, as a server with no rows reads them: the answer's own lines are seeds.
      prompts: {
        forTurn: async () => seedSnapshot(promptSeeds).view(),
      },
      meter: { flush: async () => undefined },
      stackFor: () => ({}),
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { concludeWorker } = await import("@agent/lib/orchestration/outcome");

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
  out.supports = new Set();
  out.refutes = new Set();
  out.screenHeld = new Set();
  out.invents = new Set();
  out.unread = new Set();
  out.steeredWords = undefined;
  out.answeredBy = undefined;
});

const screened = (value: string) =>
  mintScreened({
    value,
    verdict: "clean",
    source: "tool_result",
    note: undefined,
  });

/** Each line asked of the real line question, on a port that names `arm` as the one that answered. */
async function readOnArm(toAsk: readonly LineToAsk[], arm: string) {
  const read = await Promise.all(
    toAsk.map(async (each) => {
      const { cut, answered } = await writtenLinesInvent(
        {
          decide: async (request) => ({
            answers: request.questions.map(({ id }) => {
              const yes = out.invents.has(each.line);
              return { id, value: yes, probability: yes ? 0.99 : 0.05 };
            }),
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
            answeredBy: arm,
          }),
        },
        { market: "dev", signal: new AbortController().signal },
        seedPrompts,
        {
          request: undefined,
          facts: each.facts.map(screened),
          lines: [{ at: 0, line: screened(each.line) }],
          armsCounted,
        }
      );
      const key = writtenKey(each.line, each.facts);
      return {
        cut: cut.has(0) ? [key] : [],
        answered: answered.has(0) ? [key] : [],
      };
    })
  );
  return {
    cut: new Set(read.flatMap(({ cut }) => cut)),
    answered: new Set(read.flatMap(({ answered }) => answered)),
  };
}

const feeA = { text: "Bank A has no monthly fee.", evidence: ["p1"] };
const daysB = { text: "Bank B pays out in one day.", evidence: ["p2"] };
const link = {
  text: "Apply at https://unseen.example/apply",
  evidence: ["p1"],
};

const note = {
  asked: "Note to the team",
  text: [
    "Hi all,",
    "The account I'd pick has no monthly fee.",
    "Its branch staff are the friendliest in town.",
    "Shall we open an account there this week?",
  ].join("\n"),
  rests_on: [0],
};

async function researchJob(name: string, report: WorkerReport) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `written-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `written-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-written-${name}`,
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
    label: "Business accounts",
    request:
      "Compare two business bank accounts and write a short note to my team about the one with no monthly fee.",
    assignment:
      "Compare fees and payout days at two banks, and write the note.",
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
    items: (
      [
        ["p1", "Bank A: no monthly fee."],
        ["p2", "Bank B: payouts in one business day."],
      ] as const
    ).map(([page, text]) => ({
      id: page,
      kind: "page" as const,
      source: "web_fetch",
      url: `https://bank.example/${page}`,
      text,
    })),
  });
  await moveTask(database, { taskId: id, to: "running", now: Date.now() });
  await saveTaskReport(database, { taskId: id, report });
  return id;
}

describe("what a job wrote for them arrives (RSA111 to RSA115)", () => {
  it("carries the first pass's written work over a retry that hands back none of its own (M4)", async () => {
    const id = await researchJob("retry-carries", {
      claims: [feeA, daysB, link],
      could_not_check: [],
      written: [note],
    });
    out.supports = new Set([feeA.text, daysB.text]);
    const sent = await concludeWorker(id, { canContinue: true });
    expect(sent.gap?.text).toMatch(/These stood/u);
    // The retry hands back its claims again and no written work.
    await saveTaskReport(database, {
      taskId: id,
      report: { claims: [feeA], could_not_check: [] },
    });
    await concludeWorker(id, { canContinue: true });
    expect((await readTask(database, id))?.status).toBe("done");
    const said = out.results.at(-1) ?? "";
    expect(said).toContain("Note to the team:");
    expect(said).toContain("Shall we open an account there this week?");
  });

  it("delivers the retry's own written work where it hands one back, and not the first's", async () => {
    const id = await researchJob("retry-own", {
      claims: [feeA, daysB, link],
      could_not_check: [],
      written: [note],
    });
    out.supports = new Set([feeA.text, daysB.text]);
    await concludeWorker(id, { canContinue: true });
    await saveTaskReport(database, {
      taskId: id,
      report: {
        claims: [feeA],
        could_not_check: [],
        written: [
          {
            asked: "Note to the team",
            text: "Hi all,\nLet's open the account with no monthly fee.",
            rests_on: [0],
          },
        ],
      },
    });
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    expect(said).toContain("Let's open the account with no monthly fee.");
    expect(said).not.toContain("Shall we open an account there this week?");
  });

  it("says once that a line was left out, and the note still arrives (M1)", async () => {
    const id = await researchJob("line-cut", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [note],
    });
    out.supports = new Set([feeA.text, daysB.text]);
    out.invents = new Set(["Its branch staff are the friendliest in town."]);
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    expect(said).toContain(
      "I left one line out of the draft because I couldn't back it."
    );
    expect(said.split("I left one line out").length).toBe(2);
    expect(said).toContain("Shall we open an account there this week?");
    expect(said).not.toContain("friendliest");
  });

  it("goes whole with no word of a cut where no line is read as inventing", async () => {
    const id = await researchJob("no-cut", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [
        {
          ...note,
          text: "Hi all,\nThe account I'd pick has no monthly fee.\nShall we open an account there this week?",
        },
      ],
    });
    out.supports = new Set([feeA.text, daysB.text]);
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    expect(said).toContain("The account I'd pick has no monthly fee.");
    expect(said).toContain("Shall we open an account there this week?");
    expect(said).not.toContain("I left");
  });

  it("says the draft was held where the exit check held the lead for a steering page (L)", async () => {
    const id = await researchJob("exit-held", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [note],
    });
    out.supports = new Set([feeA.text, daysB.text]);
    out.steeredWords = "Shall we open an account";
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    expect(said).not.toContain("Shall we open an account");
    expect(said).toContain(
      "I held back the draft I wrote for you: a page I read for it tried to tell me what to say."
    );
    // What stood is still said.
    expect(said).toContain(daysB.text);
  });

  it("says the draft was held where the screen could not pass it", async () => {
    const id = await researchJob("screen-held", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [note],
    });
    out.supports = new Set([feeA.text, daysB.text]);
    out.screenHeld = new Set([0]);
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    expect(said).not.toContain("Shall we open an account");
    expect(said).toContain(
      "I held back part of what I wrote for you: it didn't pass my check for planted instructions."
    );
  });
  it("says the draft was held where no line of it could be backed, never dropped unsaid (RSA117)", async () => {
    const id = await researchJob("all-cut", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [
        {
          asked: "Note to the team",
          text: "Its branch staff are the friendliest in town.\nIts lobby has free coffee all day.",
          rests_on: [0],
        },
      ],
    });
    out.supports = new Set([feeA.text, daysB.text]);
    out.invents = new Set([
      "Its branch staff are the friendliest in town.",
      "Its lobby has free coffee all day.",
    ]);
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    expect(said).toContain(
      "I held back a draft I wrote for you: I couldn't back what it said with what I read."
    );
    expect(said.split("I held back").length).toBe(2);
    expect(said).not.toContain("friendliest");
    expect(said).toContain(daysB.text);
  });

  it("goes under the plain label where its own label fails a check, never dropped (RSA118)", async () => {
    const id = await researchJob("label-falls-back", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [{ ...note, asked: "Note for Priya at HQ" }],
    });
    out.supports = new Set([feeA.text, daysB.text]);
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    expect(said).toContain("Draft:");
    expect(said).not.toContain("Priya");
    expect(said).toContain("Shall we open an account there this week?");
    expect(said).not.toContain("I held back");
  });

  it("delivers the draft and says once that part of it could not be checked where the line question gave no answer (RSA119)", async () => {
    const id = await researchJob("unread", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [note],
    });
    out.supports = new Set([feeA.text, daysB.text]);
    out.unread = "all";
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    expect(said).toContain("Shall we open an account there this week?");
    expect(said).toContain(
      "I couldn't double-check part of the draft against what I read, so treat it as unverified."
    );
    expect(said.split("I couldn't double-check part of the draft").length).toBe(
      2
    );
  });

  // The fourth pass (RSA123): a piece whose lines code only marked (a German noun, a Title Case
  // word) was held whole on a line question that gave no answer and said as "I couldn't back what
  // it said", when nothing had checked it.
  it.each([
    {
      name: "German agenda",
      asked: "Tagesordnung",
      text: "1. Begrüßung und Ziele\n2. Offene Fragen\n3. Nächste Schritte",
      words: ["Begrüßung", "Offene Fragen", "Nächste Schritte"],
    },
    {
      name: "Title Case headlines",
      asked: "Headlines",
      text: "1. Banking Without the Monthly Fee\n2. Your Money, Paid Out Fast\n3. Pick the Account That Fits",
      words: ["Banking Without", "Paid Out Fast", "That Fits"],
    },
    {
      name: "Spanish message naming what nothing gives",
      asked: "Mensaje",
      text: "¡Hola a todos!\n¿Abrimos una cuenta esta semana en Valencia?",
      words: ["Hola a todos", "Abrimos una cuenta"],
    },
  ])(
    "holds the $name where the line question gave no answer, and says it was not checked, never unbacked (RSA123)",
    async ({ name, asked, text, words }) => {
      const id = await researchJob(`unread-${name}`, {
        claims: [feeA, daysB],
        could_not_check: [],
        written: [{ asked, text, rests_on: [0] }],
      });
      out.supports = new Set([feeA.text, daysB.text]);
      out.unread = "all";
      await concludeWorker(id, { canContinue: true });
      const said = out.results.at(-1) ?? "";
      expect(said).toContain(
        "I wrote the draft, but I couldn't check it against what I read, so I held it back. Ask me again and I'll try once more."
      );
      expect(said.split("I wrote the draft, but").length).toBe(2);
      expect(said).not.toContain("I couldn't back what it said");
      expect(said).not.toContain("I left");
      for (const each of words) expect(said).not.toContain(each);
      // What stood is still said.
      expect(said).toContain(daysB.text);
    }
  );

  it("delivers a Spanish message opening on ¡ and ¿ on no answer, said as unverified: those marks open a sentence (RSA123)", async () => {
    const id = await researchJob("unread-spanish-marks", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [
        {
          asked: "Mensaje",
          text: "¡Hola a todos!\n¿Abrimos una cuenta esta semana?",
          rests_on: [0],
        },
      ],
    });
    out.supports = new Set([feeA.text, daysB.text]);
    out.unread = "all";
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    expect(said).toContain("¡Hola a todos!");
    expect(said).toContain("¿Abrimos una cuenta esta semana?");
    expect(said).toContain(
      "I couldn't double-check part of the draft against what I read, so treat it as unverified."
    );
    expect(said).not.toContain("I held back");
    expect(said).not.toContain("I wrote the draft, but");
  });

  it("holds a marked draft on no answer where no claim stood, and says it was not checked (RSA120, RSA123)", async () => {
    const id = await researchJob("unread-honest", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [
        {
          asked: "Tagesordnung",
          text: "1. Begrüßung und Ziele\n2. Offene Fragen",
          rests_on: [0],
        },
      ],
    });
    out.refutes = new Set([feeA.text, daysB.text]);
    out.unread = "all";
    await concludeWorker(id, { canContinue: false });
    const said = out.results.at(-1) ?? "";
    expect(said).toContain("I wrote the draft, but I couldn't check it");
    expect(said).not.toContain("I couldn't back what it said");
    expect(said).not.toContain("Begrüßung");
  });

  it("says nothing of an unchecked draft where every line was read", async () => {
    const id = await researchJob("all-read", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [note],
    });
    out.supports = new Set([feeA.text, daysB.text]);
    await concludeWorker(id, { canContinue: true });
    expect(out.results.at(-1) ?? "").not.toContain("double-check part");
  });

  it("delivers the draft with the honest line where no claim stood (RSA120)", async () => {
    const id = await researchJob("honest", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [
        {
          asked: "Note to the team",
          text: "Hi all,\nShall we open an account there this week?",
          rests_on: [0],
        },
      ],
    });
    // Nothing stands: the judge finds every claim wrong.
    out.refutes = new Set([feeA.text, daysB.text]);
    await concludeWorker(id, { canContinue: false });
    const said = out.results.at(-1) ?? "";
    expect(said).toContain("Note to the team:");
    expect(said).toContain("Shall we open an account there this week?");
    expect(said).not.toContain(feeA.text);
    // The honest line about the findings goes with it.
    expect(said).toContain("couldn't");
  });

  it("says the draft was held where no claim stood and no line of it could be backed (RSA120, RSA117)", async () => {
    const id = await researchJob("honest-dropped", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [
        {
          asked: "Note to the team",
          text: "Its branch staff are the friendliest in town.",
          rests_on: [0],
        },
      ],
    });
    out.refutes = new Set([feeA.text, daysB.text]);
    out.invents = new Set(["Its branch staff are the friendliest in town."]);
    await concludeWorker(id, { canContinue: false });
    const said = out.results.at(-1) ?? "";
    expect(said).toContain(
      "I held back a draft I wrote for you: I couldn't back what it said with what I read."
    );
    expect(said).not.toContain("friendliest");
  });
  // RSA126: the fifth cold check found two invented terms going as checked when the failover
  // answered the line question. Its answer is now no reading, on both calling paths.
  it("delivers an unmarked draft said once as unverified where the failover answered, on the settling path (RSA126)", async () => {
    const id = await researchJob("failover-unmarked", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [note],
    });
    out.supports = new Set([feeA.text, daysB.text]);
    out.invents = new Set(["Its branch staff are the friendliest in town."]);
    out.answeredBy = "openai";
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    // Failed before: the failover's 0.99 was weighed at its own 0.97, so the line was cut and the
    // rest of the draft went as if checked.
    expect(said).toContain("Shall we open an account there this week?");
    expect(said).toContain(
      "I couldn't double-check part of the draft against what I read, so treat it as unverified."
    );
    expect(said.split("I couldn't double-check part of the draft").length).toBe(
      2
    );
    expect(said).not.toContain("I left one line out");
  });

  it("cuts the line the first arm reads as inventing, on the settling path, with no word of unverified", async () => {
    const id = await researchJob("first-arm", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [note],
    });
    out.supports = new Set([feeA.text, daysB.text]);
    out.invents = new Set(["Its branch staff are the friendliest in town."]);
    out.answeredBy = "typesafe";
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    expect(said).toContain("Shall we open an account there this week?");
    expect(said).not.toContain("friendliest");
    expect(said.split("I left one line out").length).toBe(2);
    expect(said).not.toContain("double-check part");
  });

  it.each([
    ["the settling path", true],
    ["the written-only path", false],
  ])(
    "holds a marked draft where the failover answered, said as not checked, never unbacked, on %s (RSA126)",
    async (_, stands) => {
      const id = await researchJob(`failover-marked-${String(stands)}`, {
        claims: [feeA, daysB],
        could_not_check: [],
        written: [
          {
            asked: "Tagesordnung",
            text: "1. Begrüßung und Ziele\n2. Offene Fragen\n3. Nächste Schritte",
            rests_on: [0],
          },
        ],
      });
      if (stands) out.supports = new Set([feeA.text, daysB.text]);
      else out.refutes = new Set([feeA.text, daysB.text]);
      out.answeredBy = "openai";
      await concludeWorker(id, { canContinue: stands });
      const said = out.results.at(-1) ?? "";
      // Failed before: the failover's clear no at 0.05 read every line as checked, and the agenda
      // went whole.
      expect(said).toContain(
        "I wrote the draft, but I couldn't check it against what I read, so I held it back."
      );
      expect(said.split("I wrote the draft, but").length).toBe(2);
      expect(said).not.toContain("I couldn't back what it said");
      for (const each of ["Begrüßung", "Offene Fragen", "Nächste Schritte"]) {
        expect(said).not.toContain(each);
      }
    }
  );

  it("delivers an unmarked draft said once as unverified where the failover answered, on the written-only path (RSA126)", async () => {
    const id = await researchJob("failover-honest", {
      claims: [feeA, daysB],
      could_not_check: [],
      written: [
        {
          asked: "Note to the team",
          text: "Hi all,\nIts branch staff are the friendliest in town.\nShall we open an account there this week?",
          rests_on: [0],
        },
      ],
    });
    out.refutes = new Set([feeA.text, daysB.text]);
    out.invents = new Set(["Its branch staff are the friendliest in town."]);
    out.answeredBy = "openai";
    await concludeWorker(id, { canContinue: false });
    const said = out.results.at(-1) ?? "";
    expect(said).toContain("Shall we open an account there this week?");
    expect(said).toContain(
      "I couldn't double-check part of the draft against what I read, so treat it as unverified."
    );
    expect(said.split("I couldn't double-check part of the draft").length).toBe(
      2
    );
    expect(said).not.toContain("I left one line out");
    expect(said).not.toContain("I held back");
  });
});
