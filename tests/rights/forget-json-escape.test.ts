/**
 * "Forget X" where X stands right after a line break in a kept plan's words (the convergence cold
 * check on registry 7b, H6). A plan, a step's findings and an offer are kept as JSON, where a line
 * break is the two characters "\" and "n", so a match over `JSON.stringify(value)` saw the letter
 * "n" against her name and the word boundary failed: the chain, its steps' pieces, its export and
 * the errand's plan all kept "Meera". A forget now reads a kept value's own words
 * (`jsonMentionsTerms`, over `wordsOfJson`) and takes terms out of its own strings
 * (`jsonWithoutTerms`), keys untouched.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { TaskLimits } from "@core/orchestration/limits";
import type { OpenOffer } from "@core/turn/offer";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

const {
  createChain,
  forgetInChains,
  readChain,
  stepsOfChain,
  stepWordsOf,
  chainsForExport,
  updateChainStep,
} = await import("@db/services/chains");
const { forgetInErrandRows, readErrand, errandsForExport } =
  await import("@db/services/errands");
const { createTask, forgetInTaskWords } = await import("@db/services/tasks");
const { chainPlanSchema } = await import("@core/errands/plan");
const { modelPlanWords } = await import("@agent/lib/errands/plan-words");
const { framedFromPerson } =
  await import("@core/control-plane/registry/framed");
const edits = await import("@core/memory/edits");
const { jobWords } = await import("@tests/helpers/job-words");
const { backgroundTasks } = await import("@db/schema/tasks");
const { conversationMessages } = await import("@db/schema/messaging");
const { forgetWords } = await import("@db/services/forgetting");

const client = new PGlite();
const database = drizzle(client);
const conversation = "00000000-0000-4000-8000-0000000000c3";
const person = "00000000-0000-4000-8000-0000000000d3";

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  await client.exec("SET session_replication_role = replica;");
  await client.query(
    `INSERT INTO "conversations" ("id", "channel", "provider_conversation_id", "user_id", "market") VALUES ($1, 'telegram', 'escape-chat', $2, 'in')`,
    [conversation, person]
  );
}, 120_000);
afterAll(async () => {
  await client.close();
});

const owner = {
  conversationId: conversation,
  userId: person,
  market: "in",
  channel: "telegram",
  subjectHash: "s".repeat(32),
};

const limits: TaskLimits = {
  openPerPerson: 10,
  workersPerPerson: 10,
  workersPerMarket: 50,
  chatHeadroom: 0,
  minBudgetMicros: 0,
  stepMarginMicros: 0,
};

const broken =
  "Find a table for four on Friday.\nMeera is vegan, so check the menu.";

describe("a kept JSON value's own words", () => {
  it("are matched past an escaped line break, and only its strings lose the terms", () => {
    const told = { told: "Find a table.\nMeera is vegan." };
    // The old reading, kept as the contrast: over JSON text the term is missed.
    expect(edits.mentionsTerms(JSON.stringify(told), ["Meera"])).toBe(false);
    expect(edits.jsonMentionsTerms(JSON.stringify(told), ["Meera"])).toBe(true);
    const value = { ...told, Meera: "kept key" };
    expect(
      edits.jsonMentionsTerms(JSON.stringify({ told: "Samsung EMI" }), ["Sam"])
    ).toBe(false);
    expect(edits.jsonMentionsTerms(JSON.stringify(null), ["Meera"])).toBe(
      false
    );
    const without = z
      .strictObject({ told: z.string(), Meera: z.string() })
      .parse(edits.jsonWithoutTerms(JSON.stringify(value), ["Meera"]));
    // Its key stays a key; its words lose her name after the line break as after a space.
    expect(Object.keys(without)).toEqual(["told", "Meera"]);
    expect(without.told).not.toContain("Meera");
    expect(without.Meera).toBe("kept key");
  });
});

async function chainWith(assignment: string, request: string) {
  const plan = chainPlanSchema.parse({
    label: "Dinner on Friday",
    steps: [
      {
        kind: "job",
        label: "Find a table",
        worker: "browser",
        assignment,
        legs: 1,
      },
    ],
  });
  const { chain } = await createChain(database, {
    ...owner,
    plan,
    words: modelPlanWords(plan),
    asked: framedFromPerson(request),
    estimateMicros: 0,
    endsAt: Date.now() + 86_400_000,
    zone: undefined,
    line: "Planning it.",
    now: Date.now(),
  });
  return chain;
}

/** Whatever the chain still keeps of her, read back as its store reads it, its export included. */
async function keptOfChain(chainId: string) {
  const row = await readChain(database, chainId);
  if (row === undefined) throw new Error("No chain.");
  const steps = await stepsOfChain(database, chainId);
  const exported = await chainsForExport(database, conversation);
  return {
    row,
    steps,
    next: steps.map((step) => stepWordsOf(row, step)),
    exported: JSON.stringify(
      exported.filter((entry) => JSON.stringify(entry).includes(chainId))
    ),
    everything: JSON.stringify({ row, steps }),
  };
}

describe("forgetInChains, X after a line break", () => {
  it("ends the chain, and X goes from its plan, its steps' pieces, its next leg's words and its export", async () => {
    const chain = await chainWith(broken, "Book us a table for Friday night");
    const ended = await forgetInChains(database, {
      userId: person,
      terms: ["Meera"],
      now: Date.now(),
    });
    expect(ended.map(({ id }) => id)).toContain(chain.id);
    const kept = await keptOfChain(chain.id);
    expect(kept.row.status).toBe("cancelled");
    expect(JSON.stringify(kept.row.plan)).not.toContain("Meera");
    expect(
      JSON.stringify(kept.steps.map(({ assigned }) => assigned))
    ).not.toContain("Meera");
    expect(kept.everything).not.toContain("Meera");
    // Its next leg is worded from what the rows keep: nothing of hers.
    expect(kept.next.every((read) => read.outcome === "unread")).toBe(true);
    expect(JSON.stringify(kept.next)).not.toContain("Meera");
    expect(kept.exported).not.toContain("Meera");
  });

  it("takes X out of the plan's own strings when their request names X too", async () => {
    const chain = await chainWith(
      broken,
      "Book us a table for Friday night, Meera is coming"
    );
    await forgetInChains(database, {
      userId: person,
      terms: ["Meera"],
      now: Date.now(),
    });
    const kept = await keptOfChain(chain.id);
    expect(kept.row.status).toBe("cancelled");
    expect(kept.row.request).toBeNull();
    // The plan keeps its form, its strings without her name (not a wordless plan).
    expect(kept.row.plan.label).toBe("Dinner on Friday");
    expect(JSON.stringify(kept.row.plan)).not.toContain("Meera");
    expect(kept.everything).not.toContain("Meera");
    expect(kept.exported).not.toContain("Meera");
  });

  it("takes a step's findings that name X after a line break, where the plan does not", async () => {
    const chain = await chainWith(
      "Find a table for four on Friday.",
      "Book us a table for Friday night"
    );
    await updateChainStep(database, {
      chainId: chain.id,
      place: 1,
      set: {
        findings: {
          items: [],
          summary: "Two tables free.\nMeera's choice is open.",
        },
        carry: "Booked at nine. Two tables were free.",
      },
      now: Date.now(),
    });
    await forgetInChains(database, {
      userId: person,
      terms: ["Meera"],
      now: Date.now(),
    });
    const kept = await keptOfChain(chain.id);
    expect(kept.steps[0]?.findings ?? null).toBeNull();
    expect(kept.steps[0]?.carry ?? null).toBeNull();
    expect(kept.everything).not.toContain("Meera");
  });

  it("control: clears them when X follows a space", async () => {
    const chain = await chainWith(
      "Find a table for four on Friday. Meera is vegan, so check the menu.",
      "Book us a table for Friday night"
    );
    await forgetInChains(database, {
      userId: person,
      terms: ["Meera"],
      now: Date.now(),
    });
    const kept = await keptOfChain(chain.id);
    expect(kept.row.status).toBe("cancelled");
    expect(kept.everything).not.toContain("Meera");
  });
});

async function jobWith(request: string, assignment: string) {
  const now = Date.now();
  const created = await createTask(database, {
    ...owner,
    kind: "shopping",
    label: "A table",
    ...jobWords({ request, assignment }),
    vouchedHosts: [],
    grantedTools: ["web_search", "finish_task"],
    readOnly: true,
    tainted: false,
    stepLimit: 12,
    deadlineAt: new Date(now + 6 * 60_000),
    askedMicros: 1000,
    ceiling: undefined,
    limits,
    traceIdFor: () => "trace-escape",
    now,
    errand: {
      label: "A table",
      plan: { kind: "shopping", label: "A table", vouchedHosts: [] },
    },
  });
  if (created.outcome !== "created") throw new Error("No job was made.");
  const errandId = created.errand?.id;
  if (errandId === undefined) throw new Error("No errand.");
  return { errandId, taskId: created.root.id };
}

describe("forgetInErrandRows, X starting a line of their request", () => {
  it("takes the errand's plan, its pieces and its export, as it does after a space", async () => {
    const { errandId, taskId } = await jobWith(
      "Book a table for four on Friday\nMeera is vegan",
      "Find a restaurant with vegan options for Friday."
    );
    await forgetInErrandRows(database, { userId: person, terms: ["Meera"] });
    await forgetInTaskWords(database, {
      userId: person,
      terms: ["Meera"],
      without: (text) => edits.withoutTerms(text, ["Meera"]),
    });
    const plan = (await readErrand(database, errandId))?.plan;
    expect(plan ?? null).toBeNull();
    const [task] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, taskId));
    expect(task?.request).not.toContain("Meera");
    expect(JSON.stringify(task?.asked)).not.toContain("Meera");
    const exported = await errandsForExport(database, [conversation]);
    expect(JSON.stringify(exported)).not.toContain("Meera");
  });

  it("control: clears the plan when X follows a space", async () => {
    const { errandId } = await jobWith(
      "Book a table for four on Friday, Meera is vegan",
      "Find a restaurant with vegan options for Friday."
    );
    await forgetInErrandRows(database, { userId: person, terms: ["Meera"] });
    const plan = (await readErrand(database, errandId))?.plan;
    expect(plan ?? null).toBeNull();
  });
});

/**
 * A message of ours whose sealed offer names X right after a line break, while its words and their
 * cut do not (PRG305): the step that picks which messages to scrub read the offer as JSON text,
 * where the line break is "\" and "n", so the row was never picked and the offer, whose picks a yes
 * runs in code, kept the name after the receipt said it was forgotten.
 */
async function messageWithOffer(title: string) {
  const offer: OpenOffer = {
    kind: "checkout",
    label: "A stay by the beach",
    pick: 1,
    picks: [
      {
        number: 1,
        title,
        site: "stays.example",
        link: "https://stays.example/rooms/1",
        price: "₹9,000",
      },
    ],
  };
  const [row] = await database
    .insert(conversationMessages)
    .values({
      conversationId: conversation,
      channel: "telegram",
      direction: "out",
      body: "Here is the stay I found, by the beach.",
      status: "sent",
      idempotencyKey: `offer-escape-${String(title.length)}-${String(Date.now())}`,
      offer,
    })
    .returning({ id: conversationMessages.id });
  if (row === undefined) throw new Error("No message.");
  return row.id;
}

async function offerOf(id: bigint) {
  const [row] = await database
    .select({
      body: conversationMessages.body,
      offer: conversationMessages.offer,
    })
    .from(conversationMessages)
    .where(eq(conversationMessages.id, id));
  return row;
}

describe("forgetWords, X after a line break in a message's offer", () => {
  it("takes the offer whose pick names X after a line break, as it takes one after a space", async () => {
    const afterBreak = await messageWithOffer(
      "Near the beach\nGoa Tidewell Resort"
    );
    const afterSpace = await messageWithOffer(
      "Near the beach Goa Tidewell Resort"
    );
    const forgotten = await forgetWords(database, {
      userId: person,
      workspaceId: "w",
      terms: ["Goa"],
      keepTranscript: false,
    });
    const kept = await Promise.all([afterBreak, afterSpace].map(offerOf));
    for (const row of kept) {
      // The offer goes whole, and the words that never named it stay as they were.
      expect(JSON.stringify(row?.offer ?? null)).not.toContain("Goa");
      expect(row?.offer ?? null).toBeNull();
      expect(row?.body).toBe("Here is the stay I found, by the beach.");
    }
    expect(forgotten.messages).toBe(2);
  });
});
