/**
 * `start_task` in the prompt registry (lane P's step P3b, decision SXS2-P3b-1): its three forms (the
 * plain one, the one where code is held for the session, and the one where code runs) each take
 * their description and every parameter's text from their own seed through door 1's
 * `registeredTool` and `toolWords`, as `finish_task` does (`tools-tasks.test.ts`).
 *
 * The golden test: each form's description and JSON schema, with the step's deliberate changes taken
 * back out, are byte for byte what the code handed eve before the move (`golden/tools-start-task.json`,
 * captured from the tree's own `agent/tools/tasks.ts` before the swap). The changes are one goal in
 * parts of different kinds, the one sentence of each description that says how to give it (its
 * parts each opening with their kind, decision SXS2-P3b-6), and the words cut so a person's turn
 * keeps its room under the compaction line (XI2): each named below, with what it was. So nothing
 * else a coordinator reads changed.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type * as Eve from "eve";
import type * as EveTools from "eve/tools";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { promptSeeds } from "@config/prompts/seeds";
import { lockedSentencesOf } from "@core/control-plane/registry/sentences";

// No database: a read that cannot connect fails at once (decision IC2).
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

/** Every tool eve is handed while the module loads, as eve is handed it. */
const recorded = vi.hoisted(
  (): { description: string; schema: string }[] => []
);

vi.mock("eve", async (importOriginal) => ({
  ...(await importOriginal<typeof Eve>()),
  defineDynamic: <T>(definition: T) => definition,
}));
vi.mock("eve/tools", async (importOriginal) => {
  const original = await importOriginal<typeof EveTools>();
  const { z: zod } = await import("zod");
  return {
    ...original,
    defineDynamic: <T>(definition: T) => definition,
    defineTool: (definition: Parameters<typeof original.defineTool>[0]) => {
      const schema: unknown = definition.inputSchema;
      recorded.push({
        description: zod.string().parse(definition.description),
        schema: JSON.stringify(
          schema instanceof zod.ZodType
            ? zod.toJSONSchema(schema, { io: "input", unrepresentable: "any" })
            : (schema ?? null)
        ),
      });
      return original.defineTool(definition);
    },
  };
});

const golden = z
  .array(
    z.strictObject({
      id: z.string(),
      description: z.string(),
      schemaSha256: z.string().regex(/^[0-9a-f]{64}$/u),
    })
  )
  .parse(
    JSON.parse(
      readFileSync("tests/registry/golden/tools-start-task.json", "utf8")
    )
  );

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const jsonValue = z.json();
const jsonObject = z.record(z.string(), jsonValue);

/** The plan's sentence and this round's, merged into one (OWN6). */
const mergedSentence =
  "Everything one message asks is one call, each ask a part opening with its kind and label, as '[connector] People: ...', answered together once, with a total where it has prices.";

/** The one sentence the step added to each description, after the one it follows. */
const planSentence =
  " One goal in parts of different kinds, as a trip's flights and stay, is one call whose parts each open with their kind and label, as '[flight] Flights: ...', answered together once, with a total.";

/**
 * The words the step cut so every person's turn keeps its room (decision SXS2-P3b-6), each as it
 * reads now and as it read before the move, the same meaning in fewer words: "give no parts" is
 * what code does already (shopping and flight jobs take none), "trip plans" are a plan now, and a
 * flight's and a browser's own pages and cards are their workers' to know.
 */
const trims: readonly (readonly [now: string, before: string])[] = [
  [
    "Start work of more than a few seconds",
    "Start work that takes more than a few seconds",
  ],
  [
    "comparing options, reading several pages",
    "comparing several options, reading several pages",
  ],
  [
    "music, video or file from what is here",
    "music, video or a file from what is here",
  ],
  [
    "A worker cannot see a file they sent: answer what it covers yourself",
    "A worker cannot see a file they sent, so answer what a file covers yourself",
  ],
  [
    "nor to collect LinkedIn profiles",
    "nor to collect people's LinkedIn profiles",
  ],
  [
    "A few of their words naming the job",
    "A few of their own words naming the job",
  ],
  [
    "The one line they read now: what you will actually check and any assumption, as 'checking",
    "The one line they read now. Say what you will actually check, and any assumption you made: 'checking",
  ],
  ["Pieces to run side by side", "Separate pieces to run side by side"],
  [
    "With a file in this message: true only for a part that needs the web, once you have answered from the file yourself.",
    "When they sent a file in this message: true only for a part that needs pages on the web, after you have answered from the file yourself.",
  ],
  [
    "with their photos. flight for any flight search, on Google Flights in the browser, read into a card of options, and to the step before payment when they ask. browser",
    "with their photos; give no parts. flight for any flight search: Google Flights in the browser, read into a card of options, and the airline's or a travel site's pages to the step before payment when they ask for that; give no parts. browser",
  ],
  [
    "and a place's own page they named. research",
    "and a place's own page they named; it reads options into a card. research",
  ],
  [
    "comparisons and recommendations (good spots",
    "comparisons, trip plans, and recommendations (good spots",
  ],
  // The fundamental-limits round (OWN6): everything one message asks is one call, and their own
  // records are a connector part's to read, each as it reads now and as it read before.
  [
    "Everything one message asks is one call, each ask a part opening with its kind and label, as '[connector] People: ...', answered together once, with a total where it has prices.",
    "Each separate ask is its own errand: for 'two things: X and Y', call start_task once for each, in the same step, each with its own label.",
  ],
  [
    "connector reads their own records, every one in a window, and changes nothing.",
    "connector only reads their mail, events or contacts, and changes nothing.",
  ],
];

/**
 * A schema with the round's brief taken back out (OWN7): our reading of the answer's form and its
 * depth, two fields on every form, which the golden from before the move never had.
 */
function withoutBrief(schema: string) {
  const parsed = jsonObject.parse(JSON.parse(schema));
  const properties = jsonObject.safeParse(parsed.properties);
  if (!properties.success || !("answer" in properties.data)) return schema;
  const { answer: _answer, depth: _depth, ...rest } = properties.data;
  return JSON.stringify({ ...parsed, properties: rest });
}

/** Words as they read before the step: its sentence out, and every trim back as it was. */
function asBefore(text: string) {
  return trims.reduce(
    (before, [now, was]) => before.replaceAll(now, was),
    text.replace(planSentence, "")
  );
}

/** Every parameter's text in a JSON schema, in the order the model reads them. */
function parameterTexts(schema: string): string[] {
  const found: string[] = [];
  const walk = (node: z.infer<typeof jsonValue>): void => {
    const list = z.array(jsonValue).safeParse(node);
    if (list.success) {
      for (const each of list.data) walk(each);
      return;
    }
    const object = jsonObject.safeParse(node);
    if (!object.success) return;
    const said = z.string().safeParse(object.data.description);
    if (said.success) found.push(said.data);
    for (const value of Object.values(object.data)) walk(value);
  };
  walk(jsonValue.parse(JSON.parse(schema)));
  return found;
}

/** A seed by its id, which must exist. */
function seedNamed(id: string) {
  const seed = promptSeeds.find((each) => each.id === id);
  if (seed === undefined) throw new Error(`no seed ${id}`);
  return seed;
}

/** Each form's handed schemas, by its seed's id, matched by the description its seed gives. */
const handed = new Map<string, readonly string[]>();

beforeAll(async () => {
  await import("@agent/tools/tasks");
  for (const entry of golden) {
    const body = seedNamed(entry.id).body.trim();
    handed.set(entry.id, [
      ...new Set(
        recorded
          .filter((record) => record.description === body)
          .map((record) => record.schema)
      ),
    ]);
  }
});

describe("start_task, moved into the prompt registry (SXS2-P3b-1)", () => {
  it("hands eve each form's words as before the move, but for the plan's sentence and the words cut for room (the golden test)", () => {
    expect(golden.map(({ id }) => id)).toEqual([
      "tool/start-task",
      "tool/start-task.held",
      "tool/start-task.with-code",
    ]);
    for (const entry of golden) {
      const body = seedNamed(entry.id).body.trim();
      expect(asBefore(body)).toBe(entry.description);
      // The plan's sentence is one with this round's: everything one message asks is one call (OWN6).
      expect(body).toContain(mergedSentence);
      const schemas = handed.get(entry.id) ?? [];
      expect(schemas).toHaveLength(1);
      const [schema = ""] = schemas;
      expect(sha256(asBefore(withoutBrief(schema)))).toBe(entry.schemaSha256);
      // The plan is no field of its own: its one sentence of words, and the parts it already had.
      expect(asBefore(schema)).not.toBe(schema);
    }
  });

  it("takes every parameter's text from its own seed, an earlier file's own fields aside, every limit locked", () => {
    for (const entry of golden) {
      const seed = seedNamed(entry.id);
      expect(seed.class).toBe("behaviour");
      const [schema = "{}"] = handed.get(entry.id) ?? [];
      const fromSeed = Object.values(seed.tool?.parameters ?? {});
      const inSchema = parameterTexts(schema);
      const properties = jsonObject.parse(
        jsonObject.parse(JSON.parse(schema)).properties
      );
      // An earlier file's kind and name are worded where its schema is, for batch 4b.
      const earlier = properties.earlier_file;
      const leftInCode =
        earlier === undefined
          ? []
          : parameterTexts(JSON.stringify(earlier)).filter(
              (text) => !fromSeed.includes(text)
            );
      expect({
        id: entry.id,
        unread: fromSeed.filter((text) => !inSchema.includes(text)),
        notTheSeeds: [...new Set(inSchema)].filter(
          (text) => !fromSeed.includes(text) && !leftInCode.includes(text)
        ),
      }).toEqual({ id: entry.id, unread: [], notTheSeeds: [] });
      expect(lockedSentencesOf(seed)).not.toEqual([]);
    }
  });

  it("takes a plan as parts that each open with their kind and label, in the description's one sentence and no field of its own (SXS2-P3b-6)", () => {
    for (const entry of golden) {
      const seed = seedNamed(entry.id);
      const [schema = "{}"] = handed.get(entry.id) ?? [];
      const properties = jsonObject.parse(
        jsonObject.parse(JSON.parse(schema)).properties
      );
      expect(properties.plan).toBeUndefined();
      expect(properties.parts).toMatchObject({
        type: "array",
        maxItems: 6,
        description: seed.tool?.parameters.parts,
      });
      // Its one sentence names the format by this round's example (OWN6), the trip's flights and
      // stay one plan as before.
      expect(seed.body).toContain("'[connector] People: ...'");
    }
  });
});
