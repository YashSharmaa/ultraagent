/**
 * `finish_task` in the prompt registry (the acceptance run's research step, decision SXSY2-11): its
 * description comes from `tool/finish-task`, and so does the text of its new `grid` parameter, an
 * option's rows (SXSY2-7), through door 1's `registeredTool` and `toolWords`.
 *
 * The golden test: its description is byte for byte what the code handed eve before the move, and
 * its JSON schema, with the step's deliberate changes taken back out, hashes to the schema the code
 * before the step handed eve (`golden/tools-tasks.json`, hashed from `HEAD`'s own
 * `core/orchestration/report.ts`). They are: the new `grid` parameter, and the report's room for
 * about 30 claims where it had 12 (SXSY2-6), which sets the claims' most and the largest place a
 * pick, a row or a part may rest on. So nothing else a worker reads changed.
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
      beforeSchemaSha256: z.string().regex(/^[0-9a-f]{64}$/u),
      schemaSha256: z.string().regex(/^[0-9a-f]{64}$/u),
    })
  )
  .parse(
    JSON.parse(readFileSync("tests/registry/golden/tools-tasks.json", "utf8"))
  );

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const jsonValue = z.json();
type JsonValue = z.infer<typeof jsonValue>;
const jsonObject = z.record(z.string(), jsonValue);

/** Claims a report held before the step, and so the last place one may be named by (SXSY2-6). */
const claimsBefore = 12;
const claimsNow = 30;

/**
 * The value with every place a pick, a row or a part may rest on bounded as before the step: each
 * `maximum` of a claim's place, which was one under the claims a report held, every key in place.
 */
function placesAsBefore(value: JsonValue): JsonValue {
  const list = z.array(jsonValue).safeParse(value);
  if (list.success) return list.data.map(placesAsBefore);
  const object = jsonObject.safeParse(value);
  if (!object.success) return value;
  return Object.fromEntries(
    Object.entries(object.data).map(([key, each]) =>
      key === "maximum" && each === claimsNow - 1
        ? [key, claimsBefore - 1]
        : [key, placesAsBefore(each)]
    )
  );
}

/** The schema with the step's deliberate changes taken back out, as text. */
function withoutTheStep(schema: string) {
  const read = jsonObject.parse(JSON.parse(schema));
  const properties = jsonObject.parse(read.properties);
  const { grid: _grid, ...before } = properties;
  const claims = jsonObject.parse(before.claims);
  expect(claims.maxItems).toBe(claimsNow);
  return JSON.stringify(
    placesAsBefore({
      ...read,
      properties: { ...before, claims: { ...claims, maxItems: claimsBefore } },
    })
  );
}

/**
 * Lane P step P2's deliberate changes (decision SXS2-P2-6): one sentence of its description, that a
 * search that found nothing goes in `could_not_check`, and one parameter, a part's `advice`, whose
 * text is its seed's. Taken back out, the description and the schema are the ones captured.
 */
const notFoundSentence =
  " Something you looked for and did not find is no claim: say it in could_not_check.";
const capturedDescription = golden[0]?.description ?? "";
/**
 * The fundamental-limits round's deliberate changes (OWN2, OWN4): one sentence of its description,
 * that a judgment is no gap and goes in `ranking`, and two parameters, `ranking` and `rows`, whose
 * texts are its seed's. Taken back out, the description and the schema are the ones before it.
 */
/**
 * The deep dive round's deliberate changes (decision DDD4): one sentence, that a claim is the fact
 * itself with no label of the worker's in front of it, and the judgment sentence widened, that a
 * judgment is no claim either and a read on what to do goes in `plan`, said as ours.
 */
const labelSentence =
  " Write each claim as the fact itself, with no label of yours in front of it.";
const judgmentSentence =
  " A judgment is no gap and no claim: where they asked which, who or what first, rank it in ranking; where they asked what to do or to decide, give your own read in plan, said as yours.";
/**
 * This round's deliberate change (decision JDG5): one sentence, that a claim about a document of
 * theirs says what one clause or row says, with what to change in `plan` or a part's `detail` and
 * proposed wording never in quote marks.
 */
const documentSentence =
  " Where you read a document of theirs, a claim says what one clause or row says, as it says it; what you would change goes in plan or a part's detail, and wording you propose is never in quote marks.";
// What they asked us to write goes whole in its own field, apart from the claims (RSA107).
const writtenSentence =
  " What they asked you to write (a draft, a message, rewritten lines, objections or an argument) goes whole in written, never as a claim or a part, and every fact in it is one your claims give.";
const handedDescription = capturedDescription.replace(
  "backs it.",
  `backs it.${labelSentence}${documentSentence}${notFoundSentence}${judgmentSentence}${writtenSentence}`
);

/** The schema without what they asked us to write (RSA107), as it was before that round. */
function withoutTheWritten(schema: string) {
  const read = jsonObject.parse(JSON.parse(schema));
  const { written, ...properties } = jsonObject.parse(read.properties);
  expect(written).toBeDefined();
  return JSON.stringify({ ...read, properties });
}

/** The schema as handed, with the round's `ranking` and `rows` taken back out, as text. */
function withoutTheRound(schema: string) {
  const read = jsonObject.parse(JSON.parse(schema));
  const properties = jsonObject.parse(read.properties);
  const { ranking: _ranking, rows: _rows, ...before } = properties;
  return JSON.stringify({ ...read, properties: before });
}

/** The schema as handed, with a part's `advice` taken back out, as text. */
function withoutAdvice(schema: string) {
  const read = jsonObject.parse(JSON.parse(schema));
  const properties = jsonObject.parse(read.properties);
  const parts = jsonObject.parse(properties.parts);
  const items = jsonObject.parse(parts.items);
  const fields = jsonObject.parse(items.properties);
  const { advice: _advice, ...before } = fields;
  return JSON.stringify({
    ...read,
    properties: {
      ...properties,
      parts: { ...parts, items: { ...items, properties: before } },
    },
  });
}

/**
 * The cofounder's test of 2026-11-30's deliberate changes (decisions OWN46, OWN47): one parameter,
 * `plan`, a part's `detail`, and a part's `rests_on`, which a suggestion may leave empty, with its
 * text now its seed's. Taken back out, with `rests_on` as it was, the schema is the one before.
 */
function withoutThePlan(schema: string) {
  const read = jsonObject.parse(JSON.parse(schema));
  const { plan: _plan, ...properties } = jsonObject.parse(read.properties);
  const parts = jsonObject.parse(properties.parts);
  const items = jsonObject.parse(parts.items);
  const { detail: _detail, ...fields } = jsonObject.parse(items.properties);
  const restsOn = jsonObject.parse(fields.rests_on);
  return JSON.stringify({
    ...read,
    properties: {
      ...properties,
      parts: {
        ...parts,
        items: {
          ...items,
          properties: {
            ...fields,
            rests_on: {
              minItems: 1,
              maxItems: restsOn.maxItems ?? null,
              type: restsOn.type ?? null,
              items: restsOn.items ?? null,
              description: "Claims it rests on, by place from 0.",
            },
          },
          required: ["asked", "answer", "rests_on"],
        },
      },
    },
  });
}

let handed: readonly string[] = [];

beforeAll(async () => {
  await import("@agent/tools/tasks");
  handed = [
    ...new Set(
      recorded
        .filter((record) => record.description === handedDescription)
        .map((record) => record.schema)
    ),
  ];
});

describe("finish_task, moved into the prompt registry (SXSY2-11)", () => {
  it("is handed to eve with its description byte for byte as before, and its schema as before but for the step's changes (the golden test)", () => {
    const [entry] = golden;
    expect(entry?.id).toBe("tool/finish-task");
    expect(handedDescription).not.toBe(capturedDescription);
    expect(handed).toHaveLength(1);
    const [handedSchema = ""] = handed;
    const schema = withoutTheRound(
      withoutThePlan(withoutTheWritten(handedSchema))
    );
    expect(schema).not.toBe(handedSchema);
    expect(sha256(withoutTheStep(withoutAdvice(schema)))).toBe(
      entry?.beforeSchemaSha256
    );
    expect(sha256(withoutAdvice(schema))).toBe(entry?.schemaSha256);
    expect(schema).not.toBe(withoutAdvice(schema));
  });

  it("takes its description, its grid text and a part's advice text from its seed, every sentence locked", () => {
    const seed = promptSeeds.find((each) => each.id === "tool/finish-task");
    expect(seed?.class).toBe("behaviour");
    expect(seed?.body.trim()).toBe(handedDescription);
    const [schema = "{}"] = handed;
    const properties = jsonObject.parse(
      jsonObject.parse(JSON.parse(schema)).properties
    );
    const grid = jsonObject.parse(properties.grid);
    expect(grid.description).toBe(seed?.tool?.parameters.grid);
    const advice = jsonObject.parse(
      jsonObject.parse(
        jsonObject.parse(jsonObject.parse(properties.parts).items).properties
      ).advice
    );
    expect(advice).toEqual({
      type: "boolean",
      description: seed?.tool?.parameters["parts.advice"],
    });
    // The round's ranking and rows take their words from the seed too (OWN2, OWN4).
    expect(jsonObject.parse(properties.ranking).description).toBe(
      seed?.tool?.parameters.ranking
    );
    expect(jsonObject.parse(properties.rows).description).toBe(
      seed?.tool?.parameters.rows
    );
    // A plan of ours, a suggestion's detail and what a part rests on take theirs too (OWN46, OWN47).
    expect(jsonObject.parse(properties.plan).description).toBe(
      seed?.tool?.parameters.plan
    );
    const partFields = jsonObject.parse(
      jsonObject.parse(jsonObject.parse(properties.parts).items).properties
    );
    expect(jsonObject.parse(partFields.detail).description).toBe(
      seed?.tool?.parameters["parts.detail"]
    );
    expect(jsonObject.parse(partFields.rests_on).description).toBe(
      seed?.tool?.parameters["parts.rests_on"]
    );
    expect(seed === undefined ? [] : lockedSentencesOf(seed)).not.toEqual([]);
  });
});
