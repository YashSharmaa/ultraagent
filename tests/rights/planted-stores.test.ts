/**
 * Waves 6 to 8's stores, planted as `scripts/e2e-rights.ts` plants them before a deletion
 * (`scripts/lib/rights-stores.ts`; rule 8, wave 7 leftover 23), on the real migrations and the
 * real erasure. Every one that can hold words holds the word first, none does after, the rows that
 * hold no words go too, and nobody else's are touched. The harness runs the same statements on a
 * real server, so a column that changes fails here before it fails there.
 */
import { randomBytes, generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readAuditKeyring } from "@db/services/audit/keys";
import { eraseSubjectRows } from "@db/services/erasure";
import {
  plantedWithWords,
  plantedWithoutWords,
  plantStores,
} from "../../scripts/lib/rights-stores";
import {
  aPersonWhoUsedEverything,
  countRows,
  freshDatabase,
  tablesHolding,
} from "./fixtures";

const context = freshDatabase();
const { client, database } = context;

const { privateKey } = generateKeyPairSync("ed25519");
const { keyring } = readAuditKeyring(
  (name) =>
    ({
      AUDIT_MASTER_KEY: randomBytes(32).toString("base64"),
      AUDIT_SIGNING_KEY: privateKey
        .export({ format: "der", type: "pkcs8" })
        .subarray(-32)
        .toString("base64"),
    })[name],
  false
);

async function personWithEveryStore(externalId: string, word: string) {
  const person = await aPersonWhoUsedEverything(context, { externalId, word });
  const planted = {
    conversationId: person.conversationId,
    userId: person.userId,
    market: "us",
    word,
  };
  for (const statement of plantStores(planted)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- In order, as the harness runs them.
    await client.query(statement);
  }
  return { person, planted };
}

async function countsOf(planted: Parameters<typeof plantedWithoutWords>[0]) {
  const queries = Object.entries(plantedWithoutWords(planted));
  return Object.fromEntries(
    await Promise.all(
      queries.map(
        async ([table, query]) =>
          [
            table,
            await countRows(client, query.replace("count(*)", "count(*) n")),
          ] as const
      )
    )
  );
}

beforeAll(async () => {
  await context.migrated();
});

afterAll(async () => {
  await client.close();
});

describe("the stores waves 6 to 8 added", () => {
  it("each hold the word first, and a deletion leaves none of it, and none of theirs", async () => {
    const { person, planted } = await personWithEveryStore(
      "willow-1",
      "willowword"
    );
    const other = await personWithEveryStore("aspen-1", "aspenword");
    const holding = await tablesHolding(client, "willowword");
    expect(holding).toEqual(
      expect.arrayContaining(
        plantedWithWords.map((table) => table.replace(/^public\./u, ""))
      )
    );
    const counted = await countsOf(planted);
    for (const [table, rows] of Object.entries(counted)) {
      expect({ table, rows }).toEqual({ table, rows: 1 });
    }
    const otherHolding = await tablesHolding(client, "aspenword");
    const otherCounted = await countsOf(other.planted);

    await eraseSubjectRows(database, {
      userId: person.userId,
      workspaceId: person.workspaceId,
      subjectHashes: [person.subject],
      market: "us",
      now: new Date(),
      messageFloor: undefined,
      traceFloor: undefined,
      keyring,
    });

    expect(await tablesHolding(client, "willowword")).toEqual([]);
    for (const [table, rows] of Object.entries(await countsOf(planted))) {
      expect({ table, rows }).toEqual({ table, rows: 0 });
    }
    expect(await tablesHolding(client, "aspenword")).toEqual(otherHolding);
    expect(await countsOf(other.planted)).toEqual(otherCounted);
  });
});
