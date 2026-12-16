/**
 * The typed health question's mark, backfilled (F97, decision RTP6; TQ9): on real SQL with the
 * real migrations, documents kept before the mark existed, in every shape a document has, get one
 * from the round's backfill statement, and every line in them is then marked as older. A document
 * kept after has none, the statement changes nothing run twice, the shadow reading's place only
 * moves forward, and the mark goes with its document. Made-up lines throughout.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memoryEntries } from "@core/rights/memory";
import { memoryHealthMarks } from "@db/schema/health-marks";
import { memoryDocuments } from "@db/schema/messaging";
import {
  healthMarkBackfill,
  healthMarkOf,
  noteShadowRead,
  olderLinesUnread,
} from "@db/services/health-marks";
import { applyTreeSchema } from "../../tests/helpers/living-world";

const client = new PGlite();
const database = drizzle(client);

/** Documents as they are kept today, each a shape the backfill has to read. */
const before = {
  // The usual shape: a header, then lines 0 to 4.
  plain: [
    "<!-- eve-memory-file-v1 lastAllocatedIndex=4 -->",
    "0: Priya is vegetarian",
    "1: Lives in Indiranagar, Bangalore",
    "2: Takes metformin every morning",
    "3: [rule] anything about the Goa trip goes to my wife first",
    "4: Booked the Taj in Goa for the trip",
    "",
  ].join("\n"),
  // Lines 5 to 9 went (a forget): the header still counts them, so the mark is above 9.
  gaps: [
    "<!-- eve-memory-file-v1 lastAllocatedIndex=9 -->",
    "0: Allergic to penicillin",
    "3: Physio on Tuesdays",
    "",
  ].join("\n"),
  // No header at all, an older shape: the highest line number decides.
  headless: [
    "0: Sister is Meera",
    "1: Asthma since childhood",
    "17: Runs on Sundays",
  ].join("\n"),
  // A header behind the highest line, which a hand edit can leave: the line decides.
  behind: [
    "<!-- eve-memory-file-v1 lastAllocatedIndex=2 -->",
    "0: Works at Northwind",
    "6: Sees a therapist on Fridays",
    "",
  ].join("\n"),
  // Nothing kept yet.
  empty: "<!-- eve-memory-file-v1 lastAllocatedIndex=-1 -->\n",
  // A line whose words hold a number and a colon, which must not count as a line of its own.
  wordy: [
    "<!-- eve-memory-file-v1 lastAllocatedIndex=1 -->",
    "0: Gym at 7: then work",
    "1: Blood pressure 120: 80 last check, see line 99: notes",
    "",
  ].join("\n"),
} as const satisfies Readonly<Record<string, string>>;

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // The table, as drizzle-kit writes it from the schema, unless the round's migration made it.
  const { rows } = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name = 'memory_health_marks'"
  );
  if (rows[0]?.n === 0) {
    const statements = await generateMigration(
      generateDrizzleJson({}),
      generateDrizzleJson({ memoryDocuments, memoryHealthMarks })
    );
    /* oxlint-disable eslint/no-await-in-loop -- In order, as a migration runs. */
    for (const statement of statements) {
      if (statement.includes("memory_health_marks"))
        await client.exec(statement);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }
  await database
    .insert(memoryDocuments)
    .values(Object.entries(before).map(([key, content]) => ({ key, content })));
  await client.exec(healthMarkBackfill);
}, 120_000);
afterAll(async () => {
  await client.close();
});

describe("the health mark's backfill (F97)", () => {
  it("is the very statement the round's migration runs, so the two cannot drift", () => {
    expect(readFileSync("db/migrations/0064_round_3a.sql", "utf8")).toContain(
      healthMarkBackfill
    );
  });

  it("marks every line of every document kept before it as older", async () => {
    const unmarked: string[] = [];
    for (const [key, content] of Object.entries(before)) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One document at a time.
      const mark = await healthMarkOf(database, key);
      if (mark === undefined) {
        unmarked.push(`${key}: no mark`);
        continue;
      }
      for (const entry of memoryEntries(content)) {
        if (entry.index >= mark.typedFrom)
          unmarked.push(`${key}: line ${String(entry.index)}`);
      }
      // Every older line is owed to the shadow reading, and no line twice.
      expect(olderLinesUnread(content, mark).map(({ index }) => index)).toEqual(
        memoryEntries(content).map(({ index }) => index)
      );
    }
    expect(unmarked).toEqual([]);
  });

  it("sets each mark one above the highest number the document has given a line", async () => {
    const marks = Object.fromEntries(
      await Promise.all(
        Object.keys(before).map(
          async (key): Promise<readonly [string, number | undefined]> => [
            key,
            (await healthMarkOf(database, key))?.typedFrom,
          ]
        )
      )
    );
    expect(marks).toEqual({
      plain: 5,
      gaps: 10,
      headless: 18,
      behind: 7,
      empty: 0,
      wordy: 2,
    });
  });

  it("leaves a document kept after it unmarked, so its lines read as typed, and changes nothing run again", async () => {
    await database.insert(memoryDocuments).values({
      key: "after",
      content:
        "<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->\n0: Diabetic\n",
    });
    expect(await healthMarkOf(database, "after")).toBeUndefined();
    expect(olderLinesUnread("0: Diabetic", undefined)).toEqual([]);
    // Run again, the backfill would mark it; a document already marked keeps its mark.
    await noteShadowRead(database, "plain", 3);
    await client.exec(healthMarkBackfill);
    expect(await healthMarkOf(database, "plain")).toEqual({
      typedFrom: 5,
      shadowReadTo: 3,
    });
    await database
      .delete(memoryHealthMarks)
      .where(eq(memoryHealthMarks.key, "after"));
  });

  it("moves the shadow reading's place forward only, never past the mark", async () => {
    await noteShadowRead(database, "gaps", 1);
    expect(
      olderLinesUnread(before.gaps, await healthMarkOf(database, "gaps"))
    ).toEqual([{ index: 3, text: "Physio on Tuesdays" }]);
    await noteShadowRead(database, "gaps", 0);
    expect((await healthMarkOf(database, "gaps"))?.shadowReadTo).toBe(1);
    await noteShadowRead(database, "gaps", 500);
    expect((await healthMarkOf(database, "gaps"))?.shadowReadTo).toBe(10);
    expect(
      olderLinesUnread(before.gaps, await healthMarkOf(database, "gaps"))
    ).toEqual([]);
    expect(await noteShadowRead(database, "nobody", 3)).toBe(false);
  });

  it("goes with its document", async () => {
    await database
      .delete(memoryDocuments)
      .where(eq(memoryDocuments.key, "headless"));
    expect(await healthMarkOf(database, "headless")).toBeUndefined();
  });
});
