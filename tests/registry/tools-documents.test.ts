/**
 * `make_document` in the prompt registry (the acceptance run's deck step, decision SXSY1-8): its
 * description and every parameter's text come from `tool/make-document`, and where `officeExtras`
 * is off from `tool/make-document.plain`, through door 1's `registeredTool` and `toolWords`.
 *
 * The golden test: each form's description is byte for byte what the code handed eve before the
 * move, and its JSON schema, with the step's deliberate changes taken back out, hashes to the
 * schema captured from the code before the move (`golden/tools-documents.json`). They are: the
 * `slides` text, which now asks for notes on every slide and key figures in `stats`; the new
 * `slides_asked` and `chart_here` parameters (SXSY1-1, SXSY1-7, SXSY1-11); a slide's figures as one
 * `stats` list where its single `stat` was (SXSY1-4, SXSY1-9); and, so that every turn keeps the
 * room it had, `theme`, `mode` and `density` named in their words alone, their lists checked as
 * the input is read, and a sheet's row indexes bounded by its 20,000 rows (SXSY1-9). So nothing
 * else a model reads changed.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type * as Eve from "eve";
import type * as EveTools from "eve/tools";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { promptSeeds } from "@config/prompts/seeds";
import { slideSchema, themeIds } from "@core/ports/document";
import { toolEntryOf } from "@core/control-plane/decide";
import { proposalIssues } from "@core/control-plane/registry/rules";
import { lockedSentencesOf } from "@core/control-plane/registry/sentences";
import controlPlane from "@config/control-plane";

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
    JSON.parse(
      readFileSync("tests/registry/golden/tools-documents.json", "utf8")
    )
  );

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** One object of a JSON schema, its keys in the order they were written. */
const jsonObject = z.record(z.string(), z.json());
type JsonObject = z.infer<typeof jsonObject>;

/** `read` with the object at `path` made anew by `change`, every key kept in its place. */
function changedAt(
  read: JsonObject,
  path: readonly string[],
  change: (object: JsonObject) => JsonObject
): JsonObject {
  const [key, ...rest] = path;
  if (key === undefined) return change({ ...read });
  return {
    ...read,
    [key]: changedAt(jsonObject.parse(read[key]), rest, change),
  };
}

/** A slide's single figure as the code before the step handed it, read from the spec's own field. */
const statBefore = (() => {
  const { $schema: _version, ...stat } = jsonObject.parse(
    z.toJSONSchema(slideSchema.shape.stat.unwrap(), {
      io: "input",
      unrepresentable: "any",
    })
  );
  return stat;
})();

/** The lists the code before the step handed as enums, now each field's own check (SXSY1-9). */
const listsBefore = [
  ["theme", [...themeIds]],
  ["mode", ["persuade", "read", "operate", "experience"]],
  ["density", ["light", "standard", "dense"]],
] as const;

/** A sheet's row indexes, which had zod's own bound, the largest safe integer (SXSY1-9). */
const sheetRowsBefore = [
  ["flagged", "items", "properties", "row"],
  ["tones", "items", "properties", "row"],
  ["chart", "properties", "firstRow"],
  ["chart", "properties", "lastRow"],
] as const;

/**
 * The schema with the step's deliberate changes taken back out, as text. Each object is copied,
 * changed, and put back in its place, so every key keeps its order.
 */
function withoutTheStep(schema: string) {
  let read = jsonObject.parse(JSON.parse(schema));
  read = changedAt(read, ["properties"], (properties) => {
    const { slides_asked: _asked, chart_here: _chart, ...before } = properties;
    return before;
  });
  read = changedAt(read, ["properties", "slides"], (slides) => ({
    ...slides,
    description: "For pptx.",
  }));
  // The slide's `stats` list back to its single `stat`, in the place it held.
  read = changedAt(
    read,
    ["properties", "slides", "items", "properties"],
    (slide) =>
      Object.fromEntries(
        Object.entries(slide).map(([key, value]) =>
          key === "stats" ? ["stat", statBefore] : [key, value]
        )
      )
  );
  for (const [name, values] of listsBefore) {
    read = changedAt(read, ["properties", name], (field) => ({
      ...field,
      enum: [...values],
    }));
  }
  for (const path of sheetRowsBefore) {
    read = changedAt(
      read,
      ["properties", "sheets", "items", "properties", ...path],
      (field) => ({ ...field, maximum: Number.MAX_SAFE_INTEGER })
    );
  }
  return JSON.stringify(read);
}

const seedOf = (id: string) => promptSeeds.find((seed) => seed.id === id);

/** Every parameter's text in a JSON schema. */
function parameterTexts(schema: string): string[] {
  const json = z.json();
  const found: string[] = [];
  const walk = (value: z.infer<typeof json>): void => {
    const list = z.array(json).safeParse(value);
    if (list.success) {
      for (const each of list.data) walk(each);
      return;
    }
    const object = z.record(z.string(), json).safeParse(value);
    if (!object.success) return;
    const said = z.string().safeParse(object.data.description);
    if (said.success) found.push(said.data);
    for (const each of Object.values(object.data)) walk(each);
  };
  walk(json.parse(JSON.parse(schema)));
  return found;
}

const handed = new Map<string, readonly string[]>();

beforeAll(async () => {
  await import("@agent/tools/documents");
  for (const entry of golden) {
    handed.set(entry.id, [
      ...new Set(
        recorded
          .filter((record) => record.description === entry.description)
          .map((record) => record.schema)
      ),
    ]);
  }
}, 240_000);

describe("make_document, moved into the prompt registry", () => {
  it("is handed to eve as before but for the step's deliberate changes (the golden test)", () => {
    expect(golden.map((entry) => entry.id)).toEqual([
      "tool/make-document",
      "tool/make-document.plain",
    ]);
    expect(
      golden.map((entry) => ({
        id: entry.id,
        now: (handed.get(entry.id) ?? []).map(sha256),
        before: (handed.get(entry.id) ?? []).map((schema) =>
          sha256(withoutTheStep(schema))
        ),
      }))
    ).toEqual(
      golden.map((entry) => ({
        id: entry.id,
        now: [entry.schemaSha256],
        before: [entry.beforeSchemaSha256],
      }))
    );
  });

  it("takes every word from its seeds, none left in code but the ledger's own three", () => {
    const base = seedOf("tool/make-document");
    const plain = seedOf("tool/make-document.plain");
    expect(base?.body).toBe(golden[0]?.description);
    expect(plain?.body).toBe(golden[1]?.description);
    const fromSeeds = [
      ...Object.values(base?.tool?.parameters ?? {}),
      ...Object.values(plain?.tool?.parameters ?? {}),
    ];
    const inSchemas = golden.flatMap((entry) =>
      (handed.get(entry.id) ?? []).flatMap(parameterTexts)
    );
    // The ledger's rules are `core/`'s own schema, which no seed can reach yet.
    const notTheSeeds = [...new Set(inSchemas)].filter(
      (text) => !fromSeeds.includes(text)
    );
    expect(notTheSeeds).toHaveLength(3);
    expect(
      notTheSeeds.every(
        (text) =>
          text.startsWith("Payee words") || text.startsWith("Rows to mark")
      )
    ).toBe(true);
    expect(fromSeeds.filter((text) => !inSchemas.includes(text))).toEqual([]);
  });

  it("asks for notes on every slide and key figures in stats, and for the count on every deck", () => {
    const parameters = seedOf("tool/make-document")?.tool?.parameters ?? {};
    expect(parameters.slides).toContain("Give every slide notes");
    expect(parameters.slides).toContain("Key figures go in stats");
    // Always, 0 where they gave no number: a deck without it is not made (SXSY1-11).
    expect(parameters.slides_asked).toContain("With pptx, always");
    expect(parameters.slides_asked).toContain("or 0 if they gave no number");
    expect(parameters.chart_here).toContain("as a picture");
  });

  it("are behaviour seeds of a listed tool, every sentence locked", () => {
    const seeds = golden.map((entry) => {
      const seed = promptSeeds.find((each) => each.id === entry.id);
      if (seed === undefined) throw new Error(`no seed ${entry.id}`);
      return seed;
    });
    expect(seeds.map((seed) => seed.class)).toEqual(["behaviour", "behaviour"]);
    expect(toolEntryOf(controlPlane, "make_document")).toBeDefined();
    for (const seed of seeds) {
      expect(seed.tunable ?? []).toEqual([]);
      expect(proposalIssues({ seed, candidate: { ...seed } })).toEqual([]);
      expect(lockedSentencesOf(seed).length).toBeGreaterThan(0);
    }
  });
});
