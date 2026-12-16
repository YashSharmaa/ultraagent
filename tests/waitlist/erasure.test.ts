/**
 * "Delete everything" has to reach a number left on the waitlist page, which is the one store
 * that has no account behind it. The hash is the same one the page finds it by.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { waitlistEntries } from "@db/schema/waitlist";
import { eraseSubjectRows } from "@db/services/erasure";
import { subjectHash } from "@shared/identity/subject-hash";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const number = "+12025550199";

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await pglite.close();
});

async function storedFor(numberHash: string) {
  await testDb.insert(waitlistEntries).values({
    numberHash,
    sealedNumber: "sealed",
    country: "US",
    market: "us",
    consentWording: "0123456789abcdef",
    consentedAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
  });
}

describe("a deletion and the waitlist", () => {
  it("takes the row a hash it was given finds, and leaves anyone else's", async () => {
    const theirs = subjectHash("waitlist", number);
    const someoneElse = subjectHash("waitlist", "+12025550198");
    await storedFor(theirs);
    await storedFor(someoneElse);
    await eraseSubjectRows(testDb, {
      userId: "someone",
      workspaceId: "somewhere",
      subjectHashes: [theirs],
      market: "us",
      now: new Date(),
      messageFloor: undefined,
      traceFloor: undefined,
      keyring: undefined,
    });
    const left = await testDb.select().from(waitlistEntries);
    expect(left.map((row) => row.numberHash)).toEqual([someoneElse]);
  });

  it("is given that hash for each number someone is reached by", () => {
    const source = readFileSync("agent/lib/rights/erasure.ts", "utf8");
    expect(source).toContain('subjectHash("waitlist", identity.phone)');
  });

  it("finds it by what the page stored it under", () => {
    const form = readFileSync("app/waitlist/_lib/form.ts", "utf8");
    expect(form).toContain('subjectHash("waitlist", number)');
  });
});
