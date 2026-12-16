/**
 * A name acts on one person in a circle only when it is theirs exactly (ON-RECOGNITION, ontology
 * I5(b); decision FC9), on real SQL (PGlite with the tree's schema). Over the ontology review's 40
 * made-up names people call family, in circles of 3, 5, 8 and 12, the old rule (exact, then "starts
 * with", then "contains", oldest link first) acted on someone for a name that was not in the circle:
 * "Dad" reached Dadi, "Mama" (in Hindi, an uncle) reached Ma, "Samantha" reached Ma. Now such a name
 * acts on nobody and comes back as the names it could mean, for one question; two people with one
 * name act on neither; and every exact name acts as before, through the tools themselves.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import { user } from "@db/schema/auth";
import { circleLinks } from "@db/schema/circles";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { toolContextFor } from "@tests/helpers/tool-context";

const client = new PGlite();
const database = drizzle(client);

const { personResolved, notInCircleNote } =
  await import("@agent/lib/circles/scopes");
const { linksOf } = await import("@db/services/circles");
const { careReminderSet, etaSend } = await import("@agent/tools/circles");

/** The review's 40 made-up call names (`ontology-improve/circle.py`), word for word. */
const names = [
  "Mum",
  "Mummy",
  "Ma",
  "Maa",
  "Mom",
  "Mama",
  "Mami",
  "Papa",
  "Pa",
  "Dad",
  "Daddy",
  "Dada",
  "Dadi",
  "Nana",
  "Nani",
  "Bhai",
  "Bhaiya",
  "Bhabhi",
  "Di",
  "Didi",
  "Chacha",
  "Chachi",
  "Masi",
  "Mausi",
  "Bua",
  "Tau",
  "Tai",
  "Jiju",
  "Sis",
  "Bro",
  "Priya",
  "Priyanka",
  "Raj",
  "Rajesh",
  "Sam",
  "Samantha",
  "Anu",
  "Anushka",
  "Dhruv",
  "Meera",
] as const;

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

afterAll(async () => {
  await client.close();
});

let people = 0;

async function aUser(label: string) {
  people += 1;
  const id = `circle-names-${String(people)}`;
  await database
    .insert(user)
    .values({ id, name: label, email: `${id}@example.com` });
  return id;
}

/** Someone with a circle of these names, each one person, linked in this order. */
async function aCircleOf(called: readonly string[]) {
  const me = await aUser("Me");
  /* oxlint-disable eslint/no-await-in-loop -- Links in order: the old rule took the oldest first. */
  for (const [index, name] of called.entries()) {
    const other = await aUser(name);
    await database.insert(circleLinks).values({
      pairKey: [me, other].toSorted().join(":"),
      aUserId: me,
      bUserId: other,
      aCallsB: name,
      bCallsA: "Me",
      relation: "family",
      createdAt: new Date(Date.UTC(2026, 10, 1, 0, index)),
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return me;
}

/** The old rule, kept here as the before, over the same rows `personResolved` reads. */
async function oldPersonNamed(userId: string, name: string) {
  const wanted = name.trim().toLowerCase();
  const links = await linksOf(database, userId);
  return (
    links.find((link) => link.called.toLowerCase() === wanted) ??
    links.find((link) => link.called.toLowerCase().startsWith(wanted)) ??
    links.find((link) => wanted.includes(link.called.toLowerCase()))
  );
}

/** A circle of k names drawn the same way every run: every third name from an offset. */
function circleOfSize(size: number, offset: number) {
  return Array.from(
    { length: size },
    (_, index) => names[(offset + index * 7) % names.length] ?? "Mum"
  ).filter((name, index, all) => all.indexOf(name) === index);
}

describe("a name in a circle, over the review's 40 call names", () => {
  it.each([3, 5, 8, 12])(
    "acts on someone only when it is theirs exactly, in circles of %i",
    async (size) => {
      let oldActedOutside = 0;
      const exactMissed: string[] = [];
      const actedOutside: string[] = [];
      const notOffered: string[] = [];
      /* oxlint-disable eslint/no-await-in-loop -- One circle after another, each on its own rows. */
      for (const offset of [0, 11, 23]) {
        const circle = circleOfSize(size, offset);
        const me = await aCircleOf(circle);
        for (const asked of names) {
          const before = await oldPersonNamed(me, asked);
          const after = await personResolved(me, asked);
          // Exact: it acts on that very person, as before.
          if (circle.includes(asked) && after.person?.called !== asked) {
            exactMissed.push(asked);
          }
          if (!circle.includes(asked)) {
            if (before) oldActedOutside += 1;
            if (after.person) actedOutside.push(asked);
            // What it could mean comes back to ask about, never acted on.
            if (before && !after.maybe.includes(before.called)) {
              notOffered.push(asked);
            }
          }
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      expect({ exactMissed, actedOutside, notOffered }).toEqual({
        exactMissed: [],
        actedOutside: [],
        notOffered: [],
      });
      // The before, on these circles: a name not in the circle still reached someone.
      expect(oldActedOutside).toBeGreaterThan(0);
    }
  );

  it("names the old rule's own examples, which now ask", async () => {
    const me = await aCircleOf(["Dadi", "Ma", "Di"]);
    /* oxlint-disable eslint/no-await-in-loop -- Each name asked on its own. */
    for (const [asked, meant] of [
      ["Dad", "Dadi"],
      ["Mama", "Ma"],
      ["Samantha", "Ma"],
      ["Dadi", "Dadi"],
    ] as const) {
      expect((await oldPersonNamed(me, asked))?.called).toBe(meant);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const dad = await personResolved(me, "Dad");
    expect(dad.person).toBeUndefined();
    expect(notInCircleNote("Dad", dad.maybe)).toContain("Dadi");
    expect((await personResolved(me, "Mama")).person).toBeUndefined();
    expect((await personResolved(me, "Samantha")).person).toBeUndefined();
    expect((await personResolved(me, " dadi ")).person?.called).toBe("Dadi");
  });

  it("acts on neither of two people with the same name", async () => {
    const me = await aCircleOf(["Didi", "Didi", "Mum"]);
    const asked = await personResolved(me, "Didi");
    expect(asked.person).toBeUndefined();
    expect(asked.maybe).toEqual(["Didi", "Didi"]);
    expect(notInCircleNote("Didi", asked.maybe)).toMatch(/more than one/iu);
  });
});

describe("the tools that reach someone, with a name that is not theirs exactly", () => {
  it("send nothing and set nothing, and say what to ask", async () => {
    const me = await aCircleOf(["Dadi", "Ma"]);
    const context = toolContextFor({
      auth: {
        current: messagingAuth({
          userId: me,
          channel: "telegram",
          conversationId: "00000000-0000-4000-8000-00000000c1c1",
          conversation: { channel: "telegram", conversationId: "chat" },
          market: "in",
          route: "tools",
          turnKey: "turn-circle-names",
          inboundId: 1n,
          subjectHash: "abcdefabcdefabcd",
        }),
        initiator: null,
      },
    });
    const eta = await etaSend.execute(
      {
        person: "Dad",
        place: "home",
        when: "now",
        withinMinutes: 10,
        mode: "drive",
      },
      context
    );
    expect(eta).toMatchObject({ done: false });
    expect(JSON.stringify(eta)).toContain("Dadi");
    const care = await careReminderSet.execute(
      { person: "Mama", words: "BP tablet", at: "08:00", days: [] },
      context
    );
    expect(care).toMatchObject({ set: false });
    expect(JSON.stringify(care)).toContain("Ma");
  });
});
