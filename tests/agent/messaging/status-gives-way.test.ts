/**
 * A turn's one quiet status makes way for what answers the turn (QM2), on real SQL, the real
 * Telegram adapter and a fake Bot API: "Reading it now." or "One sec." is taken back once an
 * answer, or a line about the work, lands on the same turn; a line that answers another turn, or
 * one that is not said to a turn at all, leaves it where it is. Made-up people and words.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startFakeTelegram } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import {
  applyTreeSchema,
  seedPerson,
  telegramComposition,
} from "@tests/helpers/living-world";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
}

const state = vi.hoisted((): Hoisted => ({}));

vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

const { sendOwed } = await import("@agent/lib/messaging/delivery");

const client = new PGlite();
const database = drizzle(client);
const token = "777003:status-test-token-never-to-appear";
const chat = 4545;
const conversation = {
  channel: "telegram" as const,
  conversationId: String(chat),
};

let fake: FakeTelegram;
let conversationId = "";

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  fake = await startFakeTelegram(token);
  state.composition = telegramComposition(fake, token).composition;
  // Told just now, so no daily notice falls due on the first line: an hour back crossed midnight
  // in one of the zones a person with no stated zone could be in, between 00:00 and 01:00 UTC
  // (and at 08:00 and 16:00), and the notice was folded into the status line (QG7).
  ({ conversationId } = await seedPerson(database, {
    chat,
    disclosedAt: new Date(),
  }));
});

afterAll(async () => {
  await fake.close();
  await client.close();
});

function shown() {
  return fake
    .messagesIn(chat)
    .filter(({ deleted }) => deleted !== true)
    .map(({ text }) => text);
}

async function say(turnKey: string, key: string, text: string) {
  return sendOwed({
    conversationId,
    conversation,
    market: "us",
    subjectHash: "h",
    turnKey,
    key,
    body: text,
    bubbles: [text],
  });
}

/** The channel keeps its own pace between calls to one chat, so a take-back can wait a moment. */
const waitMs = { timeout: 8000, interval: 50 };

/**
 * What a background send does next: the status gives way without anyone waiting on it, taken back
 * one message at a time, as each is proven deleted (FGT10; SXR18).
 */
async function settled() {
  await vi.waitFor(() => {
    expect(fake.callsTo("deleteMessage").length).toBeGreaterThan(0);
  }, waitMs);
}

describe(
  "the quiet status gives way to the answer (QM2)",
  { timeout: 20_000 },
  () => {
    it("takes back a status line in another language once the turn's answer lands", async () => {
      await say("turn-a", "turn-a:status", "Un segundo.");
      expect(shown()).toContain("Un segundo.");
      await say(
        "turn-a",
        "turn-a:reply:part-1",
        "El fontanero puede venir el jueves a las diez."
      );
      await settled();
      expect(shown()).not.toContain("Un segundo.");
      expect(shown()).toContain(
        "El fontanero puede venir el jueves a las diez."
      );
    });

    it("takes it back for a line about long work too", async () => {
      const before = fake.callsTo("deleteMessage").length;
      await say("turn-b", "turn-b:status", "Reading it now.");
      await say(
        "turn-b",
        "turn-b:reply:task-1a2b3c4d",
        "I'll compare the three tenancy offers and flag the break clauses."
      );
      await vi.waitFor(() => {
        expect(fake.callsTo("deleteMessage").length).toBeGreaterThan(before);
      }, waitMs);
      expect(shown()).not.toContain("Reading it now.");
    });

    it("leaves another turn's status, and one with no answer yet, where they are", async () => {
      await say("turn-c", "turn-c:status", "One sec.");
      await say(
        "turn-d",
        "turn-d:reply:part-1",
        "Your parcel is at the depot."
      );
      // A notice of ours that answers no turn takes nothing back either.
      await sendOwed({
        conversationId,
        conversation,
        market: "us",
        subjectHash: "h",
        key: "proactive:reminder:feed-the-cat",
        body: "Time to feed the cat.",
        bubbles: ["Time to feed the cat."],
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 3000);
      });
      expect(shown()).toContain("One sec.");
    });
  }
);
