/**
 * What a job that starts now answers, on real SQL: the recheck (2026-11-07) asked a question
 * before starting a job, and the host typed in the first message was refused to the worker,
 * because the question had settled the turn that first message belonged to.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { user } from "../schema/auth";
import {
  channelIdentities,
  conversationMessages,
  conversations,
  conversationTurns,
} from "../schema/messaging";
import { backgroundTasks } from "../schema/tasks";
import { workspaceMemberships, workspaces } from "../schema/workspaces";
import {
  bodiesBeforeTask,
  bodiesOfSteeredTurn,
  ensureConversation,
  jobBeforeTurn,
  provisionChannelIdentity,
  turnHasDocument,
} from "../services/messaging";
import { plantedWords } from "@tests/helpers/kept-words";

const client = new PGlite();
const database = drizzle(client);
const minute = 60_000;
const start = Date.parse("2026-11-07T10:00:00Z");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(backgroundTasks);
  await database.delete(conversationTurns);
  await database.delete(conversationMessages);
  await database.delete(conversations);
  await database.delete(channelIdentities);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
});

afterAll(async () => {
  await client.close();
});

async function aConversation(who = "person-1") {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: who,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${who}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${who}`,
    userId: identity.userId,
    market: "dev",
  });
  return { conversationId, userId: identity.userId };
}

/** A turn that answered one message of theirs, at a time, settled or still open. */
async function turn(
  conversationId: string,
  turnKey: string,
  at: number,
  body: string,
  settled: boolean
) {
  await database.insert(conversationTurns).values({
    turnKey,
    conversationId,
    market: "dev",
    stages: {},
    createdAt: new Date(at),
    outcome: settled ? "answered" : null,
  });
  await database.insert(conversationMessages).values({
    conversationId,
    channel: "simulator",
    direction: "in",
    body,
    status: "received",
    claimKey: turnKey,
    createdAt: new Date(at),
  });
}

/** A reply of ours in the conversation, at a time. */
async function reply(conversationId: string, at: number, body: string) {
  await database.insert(conversationMessages).values({
    conversationId,
    channel: "simulator",
    direction: "out",
    body,
    status: "sent",
    createdAt: new Date(at),
  });
}

describe("what a job that starts now answers", () => {
  it("takes in a message a question before it settled", async () => {
    const { conversationId } = await aConversation();
    await turn(
      conversationId,
      "asked",
      start,
      "compare savings rates at https://clar-banks.example/rates",
      true
    );
    await turn(conversationId, "answered", start + minute, "norway", false);
    const where = { conversationId, turnKey: "answered" };
    // The steered turn alone has only the answer, which is what the job lost.
    expect(await bodiesOfSteeredTurn(database, where)).toEqual(["norway"]);
    expect(await bodiesBeforeTask(database, where)).toEqual([
      "compare savings rates at https://clar-banks.example/rates",
      "norway",
    ]);
  });

  it("stops at the last job, and at half an hour", async () => {
    const { conversationId, userId } = await aConversation();
    await turn(conversationId, "old", start, "rates at old.example", true);
    await turn(
      conversationId,
      "before-job",
      start + 40 * minute,
      "fares at before.example",
      true
    );
    await database.insert(backgroundTasks).values({
      id: "00000000-0000-4000-8000-000000000001",
      rootId: "00000000-0000-4000-8000-000000000001",
      conversationId,
      userId,
      market: "dev",
      channel: "simulator",
      subjectHash: "h",
      originTurnKey: "before-job",
      kind: "research",
      label: "fares",
      request: "fares",
      assignment: "fares",
      grantedTools: [],
      readOnly: true,
      tainted: false,
      stepLimit: 10,
      deadlineAt: new Date(start + 60 * minute),
      budgetMicros: 0,
      traceId: "0".repeat(32),
      createdAt: new Date(start + 41 * minute),
    });
    await turn(
      conversationId,
      "after-job",
      start + 42 * minute,
      "and hotels at after.example",
      true
    );
    await turn(conversationId, "now", start + 45 * minute, "go ahead", false);
    expect(
      await bodiesBeforeTask(database, { conversationId, turnKey: "now" })
    ).toEqual(["and hotels at after.example", "go ahead"]);
  });

  // The second recheck's cases (2026-11-07): a question answered after the half hour, and two
  // questions whose last answer comes 31 minutes after the request. The look-back follows our
  // questions, for as long as one is kept, and not the clock.
  it("takes in the request a question answered 35 minutes later was about", async () => {
    const { conversationId } = await aConversation();
    const request = "compare savings rates at https://clar-banks.example/rates";
    await turn(conversationId, "asked", start, request, true);
    await reply(conversationId, start + 5_000, "Which country are you in?");
    await turn(
      conversationId,
      "answered",
      start + 35 * minute,
      "norway",
      false
    );
    expect(
      await bodiesBeforeTask(database, { conversationId, turnKey: "answered" })
    ).toEqual([request, "norway"]);
  });

  it("follows two questions back to the request, the last answered 31 minutes after it", async () => {
    const { conversationId } = await aConversation();
    const request = "compare savings rates at https://clar-banks.example/rates";
    await turn(conversationId, "asked", start, request, true);
    await reply(conversationId, start + 5_000, "Which country?");
    await turn(conversationId, "first", start + 10 * minute, "norway", true);
    await reply(
      conversationId,
      start + 10 * minute + 5_000,
      "Got it. Fixed or variable, and for how long?"
    );
    await turn(
      conversationId,
      "second",
      start + 31 * minute,
      "fixed rate, 12 months",
      false
    );
    expect(
      await bodiesBeforeTask(database, { conversationId, turnKey: "second" })
    ).toEqual([request, "norway", "fixed rate, 12 months"]);
  });

  it("stops at a reply that asked nothing, and at a day", async () => {
    const { conversationId } = await aConversation();
    await turn(conversationId, "chat", start, "rates at old.example", true);
    await reply(conversationId, start + 5_000, "Sure, here are today's rates.");
    await turn(
      conversationId,
      "asked",
      start + 40 * minute,
      "fares at fares.example",
      true
    );
    await reply(
      conversationId,
      start + 40 * minute + 5_000,
      "From which city?"
    );
    await turn(conversationId, "answered", start + 90 * minute, "oslo", false);
    expect(
      await bodiesBeforeTask(database, { conversationId, turnKey: "answered" })
    ).toEqual(["fares at fares.example", "oslo"]);
    const { conversationId: later } = await aConversation("person-2");
    await turn(later, "long-ago", start, "fares at stale.example", true);
    await reply(later, start + 5_000, "From which city?");
    await turn(later, "next-day", start + 25 * 60 * minute, "oslo", false);
    expect(
      await bodiesBeforeTask(database, {
        conversationId: later,
        turnKey: "next-day",
      })
    ).toEqual(["oslo"]);
  });
  // Known issue J (2026-11-07): a question with no question mark, a Greek one, and an aside of
  // theirs answered in between each lost the host typed before them.
  it.each([
    "Tell me which country you're in and I'll compare them.",
    "Σε ποια χώρα είσαι;",
    "Got it. Let me know your country.",
  ])("follows a reply that asks in words, %j", async (question) => {
    const { conversationId } = await aConversation();
    const request = "compare savings rates at https://clar-banks.example/rates";
    await turn(conversationId, "asked", start, request, true);
    await reply(conversationId, start + 5_000, question);
    await turn(
      conversationId,
      "answered",
      start + 40 * minute,
      "norway",
      false
    );
    expect(
      await bodiesBeforeTask(database, { conversationId, turnKey: "answered" })
    ).toEqual([request, "norway"]);
  });

  it("passes over an aside of theirs we answered, and keeps it", async () => {
    const { conversationId } = await aConversation();
    const request = "compare savings rates at https://clar-banks.example/rates";
    await turn(conversationId, "asked", start, request, true);
    await reply(conversationId, start + 5_000, "Which country are you in?");
    await turn(
      conversationId,
      "aside",
      start + 20 * minute,
      "wait, is norway in the EU?",
      true
    );
    await reply(conversationId, start + 20 * minute + 5_000, "No, it isn't.");
    await turn(
      conversationId,
      "answered",
      start + 45 * minute,
      "norway",
      false
    );
    expect(
      await bodiesBeforeTask(database, { conversationId, turnKey: "answered" })
    ).toEqual([request, "wait, is norway in the EU?", "norway"]);
  });

  it("does not carry an answered question of theirs with no question of ours before it", async () => {
    const { conversationId } = await aConversation();
    await turn(
      conversationId,
      "q",
      start,
      "what's the rate at old.example?",
      true
    );
    await reply(conversationId, start + 5_000, "It's 4.1% today.");
    await turn(
      conversationId,
      "now",
      start + 90 * minute,
      "fares at new.example",
      false
    );
    expect(
      await bodiesBeforeTask(database, { conversationId, turnKey: "now" })
    ).toEqual(["fares at new.example"]);
  });

  it("still stops at a pleasantry that asks nothing", async () => {
    const { conversationId } = await aConversation();
    await turn(conversationId, "chat", start, "rates at old.example", true);
    await reply(
      conversationId,
      start + 5_000,
      "Here are today's rates. Let me know if you need anything else."
    );
    await turn(conversationId, "now", start + 90 * minute, "oslo", false);
    expect(
      await bodiesBeforeTask(database, { conversationId, turnKey: "now" })
    ).toEqual(["oslo"]);
  });
});

/** A job of theirs in the conversation, started at a time, ended or not. */
async function aJob(
  conversationId: string,
  userId: string,
  at: number,
  input: {
    readonly id: string;
    readonly request: string;
    readonly hosts?: readonly string[];
    readonly parentId?: string;
    /** Their messages it answers, by our ids (SXS2-P1-1): a change to it joins these. */
    readonly ownMessageIds?: readonly string[];
  }
) {
  await database.insert(backgroundTasks).values({
    id: input.id,
    rootId: input.parentId ?? input.id,
    parentId: input.parentId ?? null,
    conversationId,
    userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-${input.id}`,
    kind: "research",
    label: "business accounts",
    request: input.request,
    assignment: input.request,
    // What it was asked, by its pieces, as a job written since registry batch 7b keeps it (PRG238).
    asked: plantedWords([{ framed: "person", words: input.request }]),
    vouchedHosts: [...(input.hosts ?? [])],
    ownMessageIds: [...(input.ownMessageIds ?? [])],
    grantedTools: [],
    readOnly: true,
    tainted: false,
    stepLimit: 10,
    deadlineAt: new Date(at + 10 * minute),
    budgetMicros: 0,
    traceId: "0".repeat(32),
    createdAt: new Date(at),
  });
}

// W14 (the founders' run of 2026-11-20, S05): a comparison job, an aside of theirs answered while
// it ran, then "actually just 3 banks, and add ..." once it had ended. The follow-up's request held
// the aside and lost the comparison.
describe("a job that follows up an earlier one (W14)", () => {
  const comparison =
    "Compare the 5 best business bank accounts at https://bank-list.example for a small software company. Give me a table with sources and your one pick.";

  it("drops an aside of theirs we answered after the last job began", async () => {
    const { conversationId, userId } = await aConversation();
    await turn(conversationId, "asked", start, comparison, true);
    await aJob(conversationId, userId, start + 8_000, {
      id: "00000000-0000-4000-8000-0000000000a1",
      request: comparison,
    });
    await turn(
      conversationId,
      "aside",
      start + 10_000,
      "what's 17% of 2,340?",
      true
    );
    await reply(conversationId, start + 12_000, "397.8");
    await reply(
      conversationId,
      start + 90_000,
      "I didn't find a solid answer. The closest page was bank-list.example (https://bank-list.example/)."
    );
    await turn(
      conversationId,
      "now",
      start + 4 * minute,
      "actually just 3 banks, and add Wise and Payoneer",
      false
    );
    expect(
      await bodiesBeforeTask(database, { conversationId, turnKey: "now" })
    ).toEqual(["actually just 3 banks, and add Wise and Payoneer"]);
  });

  // RPL3 (the replay of 3 December, S05 then S06): "actually just 3 banks, and add Wise and
  // Payoneer" changed the running comparison and joined its record; the next message's new job,
  // "two things: plan a Tokyo trip ... and set up a US LLC", was asked it again, and its answer
  // went on about bank accounts. A message a job already answers is no part of another job's ask.
  it("leaves out a message an earlier job already answers, a change to it included", async () => {
    const { conversationId, userId } = await aConversation();
    await turn(conversationId, "asked", start, comparison, true);
    await turn(
      conversationId,
      "change",
      start + 20_000,
      "actually just 3 banks, and add Wise and Payoneer",
      true
    );
    const held = await database
      .select({ id: conversationMessages.id })
      .from(conversationMessages)
      .orderBy(conversationMessages.id);
    await aJob(conversationId, userId, start + 8_000, {
      id: "00000000-0000-4000-8000-0000000000c1",
      request: comparison,
      ownMessageIds: held.map(({ id }) => String(id)),
    });
    await turn(
      conversationId,
      "now",
      start + 4 * minute,
      "Two things: plan a weekend in Kyoto, and find the cheapest way to register a company in Delaware",
      false
    );
    expect(
      await bodiesBeforeTask(database, { conversationId, turnKey: "now" })
    ).toEqual([
      "Two things: plan a weekend in Kyoto, and find the cheapest way to register a company in Delaware",
    ]);
  });

  it("keeps what they told us that a reply of ours took in: only an ask answered is settled", async () => {
    const { conversationId } = await aConversation();
    await turn(
      conversationId,
      "context",
      start,
      "We're a two-person design studio in Lisbon, mostly paid in euros",
      true
    );
    await reply(conversationId, start + 5_000, "Good to know.");
    await turn(
      conversationId,
      "now",
      start + 3 * minute,
      "find me a business account with low card fees",
      false
    );
    expect(
      await bodiesBeforeTask(database, { conversationId, turnKey: "now" })
    ).toEqual([
      "We're a two-person design studio in Lisbon, mostly paid in euros",
      "find me a business account with low card fees",
    ]);
  });

  it("finds the job before this turn, its request and the hosts it vouched", async () => {
    const { conversationId, userId } = await aConversation();
    await turn(conversationId, "asked", start, comparison, true);
    const id = "00000000-0000-4000-8000-0000000000b1";
    await aJob(conversationId, userId, start + 8_000, {
      id,
      request: comparison,
      hosts: ["bank-list.example"],
    });
    // Its worker is no job of its own.
    await aJob(conversationId, userId, start + 9_000, {
      id: "00000000-0000-4000-8000-0000000000b2",
      request: "a worker's own words",
      parentId: id,
    });
    await turn(
      conversationId,
      "now",
      start + 4 * minute,
      "actually just 3 banks, and add Wise and Payoneer",
      false
    );
    expect(
      await jobBeforeTurn(database, { conversationId, turnKey: "now" })
    ).toEqual({
      id,
      label: "business accounts",
      request: comparison,
      // Its words by their pieces too, which a follow-up carries (PRG239).
      asked: plantedWords([{ framed: "person", words: comparison }]),
      vouchedHosts: ["bank-list.example"],
      // Its own messages by id, which a follow-up's record keeps after its own (SXS2-P1-3), and what
      // it was told before them (SXS2-P1-11): this job was written with none of either.
      ownMessageIds: [],
      contextMessageIds: [],
    });
  });

  it("finds none a day back, or in another conversation", async () => {
    const { conversationId, userId } = await aConversation();
    await aJob(conversationId, userId, start, {
      id: "00000000-0000-4000-8000-0000000000c1",
      request: comparison,
    });
    await turn(
      conversationId,
      "next-day",
      start + 25 * 60 * minute,
      "and add Wise",
      false
    );
    expect(
      await jobBeforeTurn(database, { conversationId, turnKey: "next-day" })
    ).toBeUndefined();
    const { conversationId: other } = await aConversation("person-2");
    await turn(other, "elsewhere", start + 4 * minute, "and add Wise", false);
    expect(
      await jobBeforeTurn(database, {
        conversationId: other,
        turnKey: "elsewhere",
      })
    ).toBeUndefined();
  });
});

describe("whether a turn carried a document (RC1)", () => {
  it("is true for a turn with a document of theirs, and false for a picture or none", async () => {
    const { conversationId } = await aConversation();
    await turn(conversationId, "plain", start, "what's the weather", true);
    await database.insert(conversationMessages).values([
      {
        conversationId,
        channel: "simulator",
        direction: "in",
        body: "check this against the agreement",
        status: "received",
        claimKey: "with-file",
        attachments: [
          { kind: "document", mediaType: "application/pdf", reference: "r1" },
        ],
      },
      {
        conversationId,
        channel: "simulator",
        direction: "in",
        body: "look",
        status: "received",
        claimKey: "with-picture",
        attachments: [
          { kind: "image", mediaType: "image/png", reference: "r2" },
        ],
      },
    ]);
    expect(await turnHasDocument(database, "with-file")).toBe(true);
    expect(await turnHasDocument(database, "with-picture")).toBe(false);
    expect(await turnHasDocument(database, "plain")).toBe(false);
  });
});
