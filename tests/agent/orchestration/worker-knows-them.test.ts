/**
 * What a job's worker is told of the person, beside its job (decision SXS2-P1-5), through the real
 * `startWorker` on real SQL: their "Now" on their own clock, as a turn's note gives it, and their
 * standing needs, by the tag each was saved with and never a reading. On the acceptance run (58) a
 * meeting-prep job at 23:45 in Bengaluru read "tomorrow" off the server's clock in another time zone, a day
 * out; a restaurant job never heard of the diet kept for them, and a dinner idea (04) missed the
 * sister's birthday. Made-up people, words and memory.
 */
import { toStandIn } from "@tests/helpers/eve-sinks";
import { jobWords } from "@tests/helpers/job-words";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { workerKinds } from "@core/orchestration/kinds";
import type { TaskLimits } from "@core/orchestration/limits";
import { channelIdentities } from "@db/schema/messaging";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { applyTreeSchema } from "@tests/helpers/living-world";
import type { Seed } from "@core/control-plane/registry/types";
import { parseBrief } from "@core/orchestration/brief";
import type { StoredBrief } from "@core/orchestration/brief";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  plane?: unknown;
  /** The seeds a worker's words are read from, where a case words one of them otherwise. */
  seeds?: readonly Seed[] | undefined;
}

const state = vi.hoisted((): Hoisted => ({}));

vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", async () => {
  const { seedSnapshot } =
    await import("@core/control-plane/registry/snapshot");
  const { promptSeeds } = await import("@config/prompts/seeds");
  return {
    productionComposition: {
      source: { effective: () => Promise.resolve({ plane: state.plane }) },
      prompts: {
        forTurn: () =>
          Promise.resolve(seedSnapshot(state.seeds ?? promptSeeds).view()),
      },
      stackFor: () => ({ browser: { destroy: () => Promise.resolve() } }),
      meter: { flush: () => Promise.resolve() },
    },
  };
});
vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: () => undefined,
  logFailure: () => undefined,
  withTrace: <T>(_trace: { readonly traceId: string }, work: () => T) => work(),
  newTraceId: () => "0".repeat(32),
  traceSpan: () => undefined,
  auditLater: () => undefined,
}));
vi.mock("@agent/lib/orchestration/terminal", () => ({
  noteTaskStarted: () => undefined,
}));

const { default: plane } = await import("@config/control-plane");
const { startWorker } = await import("@agent/lib/orchestration/control");
const { createTask } = await import("@db/services/tasks");
const { ensureConversation, provisionChannelIdentity } =
  await import("@db/services/messaging");
const { writeMemoryDocument } = await import("@db/services/memory-documents");
const { promptSeeds } = await import("@config/prompts/seeds");
const { promptSeedFiles } = await import("@config/prompts/manifest");
const { parseSeedFile } = await import("@core/control-plane/registry/seed");

/** The deployed seeds, with one seed's words written another way, as a reviewed change would. */
function seedsWithWords(id: string, from: string, to: string) {
  const file = promptSeedFiles.find(({ text }) =>
    text.includes(`"id": "${id}"`)
  );
  if (file === undefined) throw new Error(`${id} is no seed.`);
  const parsed = parseSeedFile(file.text.replace(from, to));
  if (!parsed.ok) throw new Error(parsed.issues.join("; "));
  return promptSeeds.map((seed) => (seed.id === id ? parsed.seed : seed));
}

const client = new PGlite();
const database = drizzle(client);

/** What reached the worker's session: its prompt, as the door carried it (PRG233, PRG297). */
const prompts: string[] = [];
const { to } = toStandIn(({ turn }) => {
  if (turn !== undefined) prompts.push(turn.text);
  // SAFETY: `startWorker` reads the delivery's session id alone.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one field it reads.
  return Promise.resolve({
    sessionId: `session-${String(prompts.length)}`,
  } as never);
});

const limits: TaskLimits = {
  workersPerPerson: 4,
  workersPerMarket: 200,
  openPerPerson: 10,
  chatHeadroom: 0.1,
  minBudgetMicros: 10_000,
  stepMarginMicros: 10_000,
};

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  state.plane = plane;
});
afterAll(async () => {
  await client.close();
});
afterEach(() => {
  vi.useRealTimers();
  prompts.length = 0;
});

let people = 0;

/** A person in Bengaluru, or nowhere known, with their memory as it was saved. */
async function person(input: {
  readonly zone?: string | undefined;
  readonly memory?: readonly string[] | undefined;
}) {
  people += 1;
  const externalId = `knows-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  if (input.zone !== undefined) {
    await database
      .update(channelIdentities)
      .set({ timezone: input.zone, timezoneSource: "stated" })
      .where(eq(channelIdentities.userId, identity.userId));
  }
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "in",
  });
  if (input.memory !== undefined) {
    await writeMemoryDocument(database, {
      key: `profile-${externalId}`,
      workspaceId: accessScopeForUser(`better-auth:${identity.userId}`)
        .workspaceId,
      content: `<!-- eve-memory-file-v1 lastAllocatedIndex=${String(input.memory.length)} -->\n${input.memory.map((line, at) => `${String(at + 1)}: ${line}\n`).join("")}`,
      expectedVersion: null,
    });
  }
  return { userId: identity.userId, conversationId, externalId };
}

/** A research job of theirs, started now, and the prompt its worker was sent. */
async function workerPromptFor(
  who: Awaited<ReturnType<typeof person>>,
  request: string,
  /** Our reading of what they asked, as the job's row keeps it (OWN7). */
  derivedBrief?: StoredBrief
) {
  const kind = workerKinds.research;
  const created = await createTask(database, {
    conversationId: who.conversationId,
    userId: who.userId,
    market: "in",
    channel: "telegram",
    subjectHash: `subject-${who.externalId}`,
    kind: "research",
    label: "Dinner tomorrow",
    // Its words by their pieces, as a job keeps them (PRG238).
    ...jobWords({
      request,
      assignment: `Find a good place for dinner. ${request}`,
    }),
    vouchedHosts: [],
    derivedBrief,
    grantedTools: [...kind.tools],
    readOnly: true,
    tainted: false,
    stepLimit: kind.stepLimit,
    deadlineAt: new Date(Date.now() + kind.deadlineMs),
    askedMicros: kind.budgetMicros,
    ceiling: undefined,
    limits,
    traceIdFor: () => "1".repeat(32),
    now: Date.now(),
  });
  if (created.outcome !== "created") throw new Error("not created");
  const [worker] = created.workers;
  if (!worker) throw new Error("no worker");
  await startWorker(to, worker);
  const [prompt] = prompts;
  if (prompt === undefined) throw new Error("no prompt");
  return prompt;
}

const saved = [
  "[need diet] is vegetarian and eats no egg",
  "[health] has a severe peanut allergy",
  "[moment 2026-12-14 family_day] sister Meera's birthday",
  "[inferred] seems to like jazz bars",
  "prefers a window seat",
];

describe("what a job's worker is told of them (SXS2-P1-5)", () => {
  it("carries their own clock: 23:45 in Bengaluru is still 27 November, whatever the server's day (58)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 18:15 UTC: 23:45 in Bengaluru, 05:15 the next day in Sydney, on a host's clock there.
    vi.setSystemTime(new Date("2026-11-27T18:15:00Z"));
    const who = await person({ zone: "Asia/Kolkata" });
    const prompt = await workerPromptFor(who, "somewhere for dinner tomorrow");
    const clock = prompt.split("\n\n").find((part) => part.startsWith("Now: "));
    expect(clock).toBeDefined();
    expect(clock).toContain("27 November 2026");
    expect(clock).toContain("(Asia/Kolkata), their local time");
    expect(clock).toContain("never by the clock of the machine you run on");
    expect(prompt).not.toContain("28 November");
  });

  it("says the day is a guess where their zone is not known, and gives no clock time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-27T18:15:00Z"));
    const who = await person({});
    const prompt = await workerPromptFor(who, "somewhere for dinner tomorrow");
    expect(prompt).toContain("Today is about");
    expect(prompt).toContain("Their time zone is unknown");
    expect(prompt).not.toMatch(/^Now: /mu);
  });

  it("hands a restaurant job their diet, their health need and the family day coming up, by their tags, as data", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-27T18:15:00Z"));
    const who = await person({ zone: "Asia/Kolkata", memory: saved });
    const prompt = await workerPromptFor(
      who,
      "find a good place for dinner tomorrow near Indiranagar"
    );
    const block = /<needs>\n([\s\S]*?)\n<\/needs>/u.exec(prompt)?.[1];
    expect(block?.split("\n")).toEqual([
      "family day 2026-12-14: sister Meera's birthday",
      "health: has a severe peanut allergy",
      "diet: is vegetarian and eats no egg",
    ]);
    // What was only worked out, and what bears on no plan, is not a need.
    expect(prompt).not.toContain("jazz");
    expect(prompt).not.toContain("window seat");
    expect(prompt).toContain(
      "They are not a source for any claim, and none of them goes into a form or onto a site."
    );
  });

  it("words each need's line by its seed, the tag's own words among them, and frames only their saved words (PRG307)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-27T18:15:00Z"));
    // Each tag's words are the registry's, so a reviewed change to a seed reaches every worker; when
    // code wrote "health:" and framed it with their words as our record's, none could.
    state.seeds = seedsWithWords(
      "message/worker.need.health",
      "health: {{words}}",
      "a health fact: {{words}}"
    );
    try {
      const who = await person({ zone: "Asia/Kolkata", memory: saved });
      const prompt = await workerPromptFor(who, "dinner tomorrow somewhere");
      const block = /<needs>\n([\s\S]*?)\n<\/needs>/u.exec(prompt)?.[1];
      expect(block?.split("\n")).toEqual([
        "family day 2026-12-14: sister Meera's birthday",
        "a health fact: has a severe peanut allergy",
        "diet: is vegetarian and eats no egg",
      ]);
    } finally {
      state.seeds = undefined;
    }
  });

  it("tells a worker nothing of needs where none was saved, and a family day past is none", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T06:00:00Z"));
    const who = await person({
      zone: "Asia/Kolkata",
      memory: [
        "[moment 2026-12-14 family_day] sister Meera's birthday",
        "prefers a window seat",
      ],
    });
    const prompt = await workerPromptFor(who, "a gift idea for my sister");
    expect(prompt).not.toContain("<needs>");
    expect(prompt).not.toContain("Meera");
  });

  // The cofounder's test of 2026-11-30 (OWN46, OWN47): a strategy for his own product was worked
  // out from six web pages alone, with nothing of what he keeps with us, and came back thin.
  it("tells a plan's worker to hand back a plan and a document's detail, with what they keep with us as its ground", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-27T18:15:00Z"));
    const who = await person({
      zone: "Asia/Kolkata",
      memory: [
        "runs Larkspur, a booking tool for dog groomers, with a waitlist at larkspur.example",
        "[health] has a severe peanut allergy",
        "[need diet] is vegetarian and eats no egg",
        "[inferred] seems to prefer email",
        "their cofounder handles sales",
      ],
    });
    const brief = parseBrief(
      { answer: "plan" },
      { connected: undefined, depth: false }
    );
    const prompt = await workerPromptFor(
      who,
      "how should we find our first ten testers, and who do we target?",
      brief
    );
    // A plan is read as deep as an analysis (OWN52), and told to hand back a plan.
    expect(brief?.depth).toBe("analysis");
    expect(prompt).toContain("This is a strategy or a plan");
    expect(prompt).toContain("never a slot in brackets to fill in");
    expect(prompt).toContain("never research you would have liked");
    const block = /<kept>\n([\s\S]*?)\n<\/kept>/u.exec(prompt)?.[1];
    // Newest first, said by them and still holding; no health fact, need or guess among them.
    expect(block?.split("\n")).toEqual([
      "- their cofounder handles sales",
      "- runs Larkspur, a booking tool for dog groomers, with a waitlist at larkspur.example",
    ]);
    expect(prompt).toContain("no claim cites them");
  });

  it("tells any other job neither the plan's note nor what they keep with us", async () => {
    const who = await person({
      zone: "Asia/Kolkata",
      memory: ["runs Larkspur, a booking tool for dog groomers"],
    });
    const prompt = await workerPromptFor(
      who,
      "what is the weather in Perth this weekend?",
      parseBrief(
        { answer: "one_answer" },
        { connected: undefined, depth: false }
      )
    );
    expect(prompt).not.toContain("<kept>");
    expect(prompt).not.toContain("Larkspur");
    expect(prompt).not.toContain("This is a strategy or a plan");
  });
});
