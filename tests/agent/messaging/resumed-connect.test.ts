/**
 * A turn that runs on an account that just came in asks for nothing its ask does not need, and
 * never for files.write (decision SXSY4-1). The acceptance run 15 (2026-11-26): "What's on my
 * calendar for the rest of this week? And find me a free hour on Friday afternoon for a call." sent
 * one link, the code connected Google for reading, and the turn that ran on the code sent a second
 * link for Docs, Sheets and Slides nobody had asked for ("To do that I need one more OK from Google
 * ... It adds: save files I make for you as Docs, Sheets and Slides"), a second consent round and a
 * second code. Now that turn's link for the same provider goes only for what a tool of that turn
 * said it lacks, files.write never, and anything else is told to the model with no link. On real SQL,
 * with only the chat and the account read faked. Made-up people.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ToolContext } from "eve/tools";
import type { ConversationRef } from "@core/ports/channel";
import { connectorAttempts } from "@db/schema/connectors";
import {
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { seedPrompts, seedRegistry } from "@tests/helpers/prompts";
import { freshDatabase } from "@tests/rights/fixtures";

const { client, database, migrated } = freshDatabase();

/** What reached the chat, and what their Google account allows as the link reads it. */
interface Far {
  readonly said: string[];
  abilities: readonly string[];
}
const far = vi.hoisted((): Far => ({
  said: [],
  abilities: ["mail.read", "calendar.read", "contacts.read"],
}));

vi.mock("@db", () => ({
  get db() {
    return database;
  },
}));
vi.mock("@db/services/connectors", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Their one Google account, the one that just came in; any other name is one they have not got.
  readConnectorAccount: (_userId: string, _provider: string, name?: string) =>
    Promise.resolve(
      name === undefined || name === "primary"
        ? { account: "primary", status: "active", abilities: far.abilities }
        : undefined
    ),
}));
vi.mock("@compose/door", () => ({
  openDoor: () =>
    Promise.resolve({
      tell: (_conversation: ConversationRef, text: string) => {
        far.said.push(text);
        return Promise.resolve([{ mode: "native", id: "sent-1" }]);
      },
    }),
}));
vi.mock("@compose/production", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  productionComposition: {
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    // The real registry on its deployed seeds: the note is worded as production words it.
    get prompts() {
      return seedRegistry;
    },
    ledger: {
      record: () => Promise.resolve(true),
      require: () => Promise.resolve(),
    },
    telemetry: {
      newTraceId: () => "0".repeat(32),
      span: () => undefined,
      metric: () => undefined,
    },
    world: () => Promise.resolve({}),
    // A connector that can ask for every scope it names, so no link waits on the founders (WA2).
    stackFor: () => ({ connectorFor: () => ({}) }),
  },
  ledgerJobs: {},
  ledgerKeyring: () => undefined,
}));

vi.stubEnv("BETTER_AUTH_URL", "https://assistant.example");
vi.stubEnv("LIVE_TUNNEL", "");
const { sendConnectLink } = await import("@agent/lib/google-workspace/connect");
const { noteNeededAbilities } =
  await import("@agent/lib/messaging/grant-answers");
const { resumedTags } = await import("@agent/lib/messaging/link-codes");

let conversationId = "";
let userId = "";
let turns = 0;

/**
 * A turn of theirs in this chat, as the tool gets it, with its row as the code step opens it: a
 * turn that runs on an account that just came in carries that provider (`resumedTags`).
 */
async function aTurn(
  resumedFor?: string
): Promise<ToolContext["session"]["auth"]> {
  turns += 1;
  const turnKey = `turn-resumed-${String(turns)}`;
  await openConversationTurn(database, {
    turnKey,
    conversationId,
    market: "dev",
    stages: {},
    tags:
      resumedFor === undefined
        ? {}
        : resumedTags({
            said: "Done, your Google account is connected.",
            // What came in, as the turn that waited is told it (PRG163, PRG297).
            resume: { kind: "app", app: "the app" },
            connected: {
              provider: resumedFor,
              account: "primary",
              rowKey: resumedFor,
            },
          }),
  });
  return {
    current: messagingAuth({
      userId,
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: BigInt(turns),
      subjectHash: "subject-resumed-connect",
    }),
    initiator: null,
  };
}

const linked = /https:\/\/assistant\.example\/connect\/link\/[\w-]{43}/u;
/** What the model is told where no link goes, as the deployed seed words it. */
const notNow = seedPrompts.text("note/connect.resumed").text;

beforeAll(async () => {
  await migrated();
});

beforeEach(async () => {
  far.said.length = 0;
  far.abilities = ["mail.read", "calendar.read", "contacts.read"];
  await database.delete(connectorAttempts);
  const id = `person-${crypto.randomUUID()}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: id,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${id}@channel.invalid`,
  });
  userId = identity.userId;
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${id}`,
    userId,
    market: "dev",
  });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await client.close();
});

describe("the turn that runs on a code asks for nothing its ask does not need (SXSY4-1)", () => {
  it("sends no second link for Docs, Sheets and Slides nobody asked for, as run 15's did", async () => {
    const answer = await sendConnectLink(
      await aTurn("google"),
      ["files.write"],
      "google"
    );
    // Run 15's own: a second link went ("To do that I need one more OK from Google").
    expect(answer.said).toBe(false);
    expect(far.said).toHaveLength(0);
    expect(await database.select().from(connectorAttempts)).toHaveLength(0);
    expect(answer.note).toBe(notNow);
  });

  it("never asks for files.write there, even where a tool of that turn lacked it", async () => {
    const turn = await aTurn("google");
    await noteNeededAbilities(turn, "google", ["files.write"]);
    const answer = await sendConnectLink(turn, ["files.write"], "google");
    expect(answer).toMatchObject({ said: false });
    expect(far.said).toHaveLength(0);
  });

  it("sends a link for what a tool of that turn said it lacks, and only that", async () => {
    const turn = await aTurn("google");
    // "add it to my calendar" ran on the code and found the account only reads (RH6's miss).
    await noteNeededAbilities(turn, "google", ["calendar.write"]);
    const needed = await sendConnectLink(turn, ["calendar.write"], "google");
    expect(needed.said).toBe(true);
    expect(far.said[0]).toMatch(linked);
    const [attempt] = await database.select().from(connectorAttempts);
    expect(attempt?.abilities).toContain("calendar.write");
    expect(attempt?.abilities).not.toContain("files.write");
    // More than the tool lacked is not that: nothing goes.
    const more = await sendConnectLink(
      await aTurn("google"),
      ["calendar.write", "tasks.write"],
      "google"
    );
    expect(more).toMatchObject({ said: false });
    expect(far.said).toHaveLength(1);
  });

  it("sends no renewal of everything they allow on that turn either", async () => {
    const answer = await sendConnectLink(await aTurn("google"), [], "google", {
      renew: true,
    });
    expect(answer).toMatchObject({ said: false });
    expect(far.said).toHaveLength(0);
  });

  it("leaves every other turn as it was: an ask for files.write gets its link", async () => {
    const plain = await sendConnectLink(
      await aTurn(),
      ["files.write"],
      "google"
    );
    expect(plain.said).toBe(true);
    // A turn resumed for another provider asks Google as before ("connect Outlook and Google").
    const other = await sendConnectLink(
      await aTurn("microsoft"),
      ["files.write"],
      "google"
    );
    expect(other.said).toBe(true);
    // Another account of theirs at the same provider is another ask ("and my work one").
    const work = await sendConnectLink(await aTurn("google"), [], "google", {
      account: "work",
    });
    expect(work.said).toBe(true);
    expect(far.said).toHaveLength(3);
  });
});
