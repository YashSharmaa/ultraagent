/**
 * A locked file's password, once sealed for a job, is gone from the conversation's own record
 * (finding 123, decision A2B8): triage and every later reading of the transcript would otherwise
 * send it to a model again with each new message. Real SQL on PGlite; a made-up password, built
 * at run time.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ensureConversation,
  provisionChannelIdentity,
  recentTranscript,
  redactInConversation,
  storeInboundMessage,
} from "@db/services/messaging";
import { applyTreeSchema } from "../../helpers/living-world";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await applyTreeSchema(client, database);
});
afterAll(async () => {
  await client.close();
});

describe("a sealed file password (finding 123)", () => {
  it("is taken out of every message of that conversation, and only that one", async () => {
    const password = ["Tulip", "Harbour", String(4000 + 471)].join("-");
    const chats = await Promise.all(
      ["98001", "98002"].map(async (externalId) => {
        const { identity } = await provisionChannelIdentity(database, {
          channel: "telegram",
          externalId,
          market: "us",
          method: "channel_sender",
          syntheticEmail: `sealed-${externalId}@channel.invalid`,
        });
        const conversationId = await ensureConversation(database, {
          channel: "telegram",
          providerConversationId: externalId,
          userId: identity.userId,
          market: "us",
        });
        await storeInboundMessage(database, {
          conversationId,
          channel: "telegram",
          providerEventId: `telegram:sealed-${externalId}`,
          providerMessageId: `m-${externalId}`,
          body: `the statement is locked, the password is ${password}`,
        });
        return conversationId;
      })
    );
    const [here = "", elsewhere = ""] = chats;
    await redactInConversation(database, here, [password]);
    const said = (await recentTranscript(database, here, 10))
      .map((row) => row.body)
      .join("\n");
    expect(said).not.toContain(password);
    expect(said).toContain("[password]");
    // Another conversation is not this job's to touch.
    const other = (await recentTranscript(database, elsewhere, 10))
      .map((row) => row.body)
      .join("\n");
    expect(other).toContain(password);
  });
});

describe("start_task's sealing (finding 123)", () => {
  it("takes the password out of the conversation's record as it seals it, before the job's words go", () => {
    const tool = readFileSync("agent/tools/tasks.ts", "utf8");
    const start = tool.indexOf("async function sealedFor(");
    const body = tool.slice(start, tool.indexOf("\n}\n", start));
    const redact = body.indexOf(
      "await redactInConversation(db, turn.conversationId, [password])"
    );
    expect(
      redact,
      "sealing no longer takes the password out of the record"
    ).toBeGreaterThan(0);
    expect(redact).toBeGreaterThan(body.indexOf("await sealJobSecret("));
    expect(redact).toBeLessThan(body.indexOf("return {"));
  });
});
