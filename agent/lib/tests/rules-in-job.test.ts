/**
 * MEM-RULE-SELECTIVITY's shadow at the job seam, on real SQL with a scripted decision port: a job
 * whose assignment holds a rule's detail asks one question about that rule, as the message family,
 * and comes back with its band; a job that holds none asks nothing; a failure is unread, never no.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { productionComposition } from "@compose/production";
import type { DecideRequest } from "@core/ports/llm";
import * as Database from "@db";
import { provisionChannelIdentity } from "@db/services/messaging";
import { writeMemoryDocument } from "@db/services/memory-documents";
import { ensureScope } from "@db/services/scope";
import { ruleBandsForJob } from "@agent/lib/memory/rules-in-job";

const client = new PGlite();
const database = drizzle(client);
let principalId = "";

const turn = {
  market: "in",
  channel: "telegram",
  subjectHash: "abcdefabcdefabcd",
  turnKey: "turn-rules-in-job",
} as const;

/** The decision port, scripted: each request is kept, and every answer has this chance. */
function scripted(chance: number | "throws") {
  const asked: DecideRequest[] = [];
  const llm = {
    decide: (request: DecideRequest) => {
      asked.push(request);
      if (chance === "throws") return Promise.reject(new Error("timed out"));
      return Promise.resolve({
        answers: [
          { id: "rule_applies", value: chance >= 0.5, probability: chance },
        ],
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      });
    },
  };
  // SAFETY: only `llm.decide` is read from a stack on this path.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A made-up stack for one job.
  const stack = { llm } as never;
  const stackFor = vi
    .spyOn(productionComposition, "stackFor")
    .mockReturnValue(stack);
  return {
    asked,
    restore: () => {
      stackFor.mockRestore();
    },
  };
}

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: "rules-person",
    market: "dev",
    method: "channel_sender",
    syntheticEmail: "rules-person@channel.invalid",
  });
  principalId = `better-auth:${identity.userId}`;
  const { accessScopeForUser } = await import("@shared/identity/access-scope");
  const scope = accessScopeForUser(principalId);
  await ensureScope(scope);
  await writeMemoryDocument(database, {
    key: "rules-person-profile",
    workspaceId: scope.workspaceId,
    expectedVersion: null,
    content: `<!-- eve-memory-file-v1 lastAllocatedIndex=2 -->
0: Meera is my accountant
1: [rule] [relies 0] any invoice over $5,000 goes to my accountant first
2: Lives in Indiranagar, Bangalore
`,
  });
});

afterAll(async () => {
  await client.close();
});

describe("a rule's detail in a job", () => {
  it("asks one question about it, as the message family, and keeps the band", async () => {
    const { asked, restore } = scripted(0.08);
    const bands = await ruleBandsForJob({
      principalId,
      turn,
      assignment:
        "Find a restaurant in Gurgaon for Friday. Send the invoice to Meera first.",
    });
    restore();
    expect(bands).toEqual(["not"]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      route: "triage",
      family: "message",
      channel: "telegram",
    });
    expect(asked[0]?.questions.map(({ id }) => id)).toEqual(["rule_applies"]);
    expect(JSON.stringify(asked[0]?.input)).toContain(
      "A rule they set: any invoice over $5,000 goes to my accountant first"
    );
  });

  it("asks nothing for a job that holds no detail of a rule", async () => {
    const { asked, restore } = scripted(0.9);
    expect(
      await ruleBandsForJob({
        principalId,
        turn,
        assignment: "Find a restaurant in Gurgaon",
      })
    ).toEqual([]);
    restore();
    expect(asked).toEqual([]);
  });

  it("is unread, never no, when the question fails", async () => {
    const { restore } = scripted("throws");
    expect(
      await ruleBandsForJob({
        principalId,
        turn,
        assignment: "Pay the $7,200 invoice, ask Meera",
      })
    ).toEqual(["unread"]);
    restore();
  });
});
