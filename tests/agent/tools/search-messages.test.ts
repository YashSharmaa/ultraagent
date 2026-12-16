/**
 * Their own messages searched in the first market's scripts (MEM-MERGE-GUARD's word class, memory
 * I1), through the real tool on real SQL: a vowel sign or a nukta is part of its word, so a search
 * in Devanagari or Gurmukhi finds what they said, where it found nothing to search on before, and
 * Hindi's little words are not what it looks for. Made-up messages only.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";
import { indicQueries } from "@core/memory/tests/merge-probes";

const client = new PGlite();
const database = drizzle(client);

const { default: searchMessages } =
  await import("@agent/tools/search_messages");

/** What they said earlier, one message each, in the scripts the queries are in. */
const said = [
  "कल रात गुड़गांव के उस रेस्टोरेंट में डिनर बहुत अच्छा था",
  "ਕੱਲ੍ਹ ਰੈਸਟੋਰੈਂਟ ਵਿੱਚ ਡਿਨਰ ਬਹੁਤ ਵਧੀਆ ਸੀ",
  "मीरा का इनवॉइस अगले हफ़्ते आएगा",
  "சென்னை உணவகம் நன்றாக இருந்தது",
  "কলকাতার রেস্তোরাঁ খুব ভালো ছিল",
  "અમદાવાદ હોટેલ બુક કરી",
  "पुण्यातील डॉक्टर उद्या भेटतील",
  "హైదరాబాద్ ఆసుపత్రి అపాయింట్‌మెంట్ రేపు",
  "ಬೆಂಗಳೂರು ಶಾಲೆ ಸೋಮವಾರ ತೆರೆಯುತ್ತದೆ",
  "the plumber comes on Thursday",
];

let context = toolContextFor();

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: "searcher",
    market: "dev",
    method: "channel_sender",
    syntheticEmail: "searcher@channel.invalid",
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: "thread-searcher",
    userId: identity.userId,
    market: "dev",
  });
  let throughId = 0n;
  /* oxlint-disable eslint/no-await-in-loop -- Stored in the order they came. */
  for (const [index, body] of [...said, "what did I say?"].entries()) {
    const stored = await storeInboundMessage(database, {
      conversationId,
      channel: "simulator",
      providerEventId: `searcher-event-${String(index)}`,
      providerMessageId: `searcher-message-${String(index)}`,
      body,
    });
    throughId = stored.id;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const turnKey = "turn-searcher";
  await claimBurst(database, { conversationId, throughId, claimKey: turnKey });
  await openConversationTurn(database, {
    turnKey,
    conversationId,
    market: "dev",
    stages: {},
    tags: {},
  });
  context = toolContextFor({
    auth: {
      current: messagingAuth({
        userId: identity.userId,
        channel: "simulator",
        conversationId,
        conversation: { channel: "simulator", conversationId: "thread" },
        market: "dev",
        route: "tools",
        turnKey,
        inboundId: throughId,
        subjectHash: "abcdefabcdefabcd",
      }),
      initiator: null,
    },
  });
});

afterAll(async () => {
  await client.close();
});

const answer = z.looseObject({
  found: z.number(),
  searchedFor: z.array(z.string()).optional(),
  messages: z.array(z.looseObject({ said: z.string() })),
});

async function search(words: string) {
  return answer.parse(await searchMessages.execute({ words }, context));
}

describe("a search in their own script", () => {
  it.each(indicQueries)(
    "%s finds what they said, by whole words",
    async (_name, query) => {
      const result = await search(query);
      expect(result.found).toBeGreaterThan(0);
      // Each word searched for is one they typed, whole: no word is cut at a vowel sign.
      for (const term of result.searchedFor ?? []) {
        expect(query.toLowerCase().split(/\s+/u)).toContain(term);
      }
      // The message it found holds one of those words.
      expect(
        result.messages.some(({ said: body }) =>
          (result.searchedFor ?? []).some((term) => body.includes(term))
        )
      ).toBe(true);
    }
  );

  it("leaves Hindi's little words and a time out of what it looks for", async () => {
    const result = await search("पिछले हफ़्ते वाला रेस्टोरेंट में डिनर");
    expect(result.searchedFor).toEqual(["रेस्टोरेंट", "डिनर"]);
  });

  it("and the same for Hindi in Latin letters", async () => {
    expect(
      (await search("kal wala restaurant Indiranagar")).searchedFor
    ).toEqual(["restaurant", "indiranagar"]);
  });

  it("still finds an English message by its words", async () => {
    const result = await search("plumber Thursday");
    expect(result.found).toBe(1);
    expect(result.searchedFor).toEqual(["plumber", "thursday"]);
  });
});
