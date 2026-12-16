/**
 * Agents round 2's three new tools, moved into the prompt registry at the merge of `main`'s
 * v0.33.14 into the registry's batches 1, 2 and 4a (decision PRG102): `find-time`,
 * `business-errand` and `agent-bots` take their description and every parameter's text from their
 * seeds in `config/prompts/tool/`, through door 1's `registeredTool` and `toolWords`, as batch 4a's
 * tools do. The golden test: what eve is handed for each, its description and its input's JSON
 * schema with every parameter's text, is byte for byte what `main`'s code handed it before the
 * move (`golden/tools-agents-2.json`, captured from that code before the swap).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type * as Eve from "eve";
import type * as EveTools from "eve/tools";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { promptSeeds } from "@config/prompts/seeds";
import { toolEntryOf } from "@core/control-plane/decide";
import { proposalIssues } from "@core/control-plane/registry/rules";
import { lockedSentencesOf } from "@core/control-plane/registry/sentences";
import controlPlane from "@config/control-plane";

// No database: a read that cannot connect fails at once and offers everything (decision IC2).
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

/** Every tool eve is handed while these modules load, as eve is handed it. */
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
  const standard = zod.object({
    "~standard": zod.object({
      jsonSchema: zod.object({
        input: zod.custom<(options: { target: string }) => object>(
          (value) => value instanceof Function
        ),
      }),
    }),
  });
  return {
    ...original,
    defineDynamic: <T>(definition: T) => definition,
    defineTool: (definition: Parameters<typeof original.defineTool>[0]) => {
      const schema: unknown = definition.inputSchema;
      const emitted = standard.safeParse(schema);
      recorded.push({
        // eve's brand is the description's own string at run time (registry batch 7b, PRG230).
        description: zod.string().parse(definition.description),
        schema: JSON.stringify(
          schema instanceof zod.ZodType
            ? zod.toJSONSchema(schema, { io: "input", unrepresentable: "any" })
            : emitted.success
              ? emitted.data["~standard"].jsonSchema.input({
                  target: "draft-2020-12",
                })
              : (schema ?? null)
        ),
      });
      return original.defineTool(definition);
    },
  };
});

/** The modules that define round 2's three tools, each loaded as eve loads it. */
const toolModules = [
  "agent/tools/find_time.ts",
  "agent/tools/business_errand.ts",
  "agent/tools/agent_bots.ts",
];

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
      readFileSync("tests/registry/golden/tools-agents-2.json", "utf8")
    )
  );

const json = z.json();
type Json = z.infer<typeof json>;

/** Every parameter's text in a JSON schema, in the order the model reads them. */
function parameterTexts(schema: string): string[] {
  const found: string[] = [];
  const walk = (node: Json): void => {
    const list = z.array(json).safeParse(node);
    if (list.success) {
      for (const each of list.data) walk(each);
      return;
    }
    const object = z.record(z.string(), json).safeParse(node);
    if (!object.success) return;
    const said = z.string().safeParse(object.data.description);
    if (said.success) found.push(said.data);
    for (const value of Object.values(object.data)) walk(value);
  };
  walk(json.parse(JSON.parse(schema)));
  return found;
}

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** Each golden tool's schemas as eve was handed them, found by its description. */
const handedSchemas = new Map<string, readonly string[]>();

beforeAll(async () => {
  /* oxlint-disable eslint/no-await-in-loop -- One module at a time, against the eve/tools mock race. */
  for (const file of toolModules) {
    await import(/* @vite-ignore */ join(process.cwd(), file));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  for (const entry of golden) {
    handedSchemas.set(entry.id, [
      ...new Set(
        recorded
          .filter((record) => record.description === entry.description)
          .map((record) => record.schema)
      ),
    ]);
  }
}, 240_000);

describe("agents round 2's tools, moved into the prompt registry", () => {
  it("are handed to eve byte for byte as main's code handed them: each description and its JSON schema (the golden test)", () => {
    expect(golden.map((entry) => entry.id)).toEqual([
      "tool/find-time",
      "tool/business-errand",
      "tool/agent-bots",
    ]);
    expect(
      golden.map((entry) => ({
        id: entry.id,
        schemas: (handedSchemas.get(entry.id) ?? []).map(sha256),
      }))
    ).toEqual(
      golden.map((entry) => ({ id: entry.id, schemas: [entry.schemaSha256] }))
    );
  });

  it("take every word from their seeds: the description and each parameter's text, none left in code", () => {
    const read = golden.map((entry) => {
      const seed = promptSeeds.find((each) => each.id === entry.id);
      const fromSeed = Object.values(seed?.tool?.parameters ?? {});
      const inSchema = (handedSchemas.get(entry.id) ?? []).flatMap(
        parameterTexts
      );
      return {
        id: entry.id,
        kind: seed?.kind,
        description: seed?.body,
        unread: fromSeed.filter((text) => !inSchema.includes(text)),
        notTheSeeds: [...new Set(inSchema)].filter(
          (text) => !fromSeed.includes(text)
        ),
      };
    });
    expect(read).toEqual(
      golden.map((entry) => ({
        id: entry.id,
        kind: "tool",
        description: entry.description,
        unread: [],
        notTheSeeds: [],
      }))
    );
  });

  it("are behaviour seeds, as none can do what cannot be undone, and every sentence of each is locked", () => {
    const seeds = golden.map((entry) => {
      const seed = promptSeeds.find((each) => each.id === entry.id);
      if (seed === undefined) throw new Error(`no seed ${entry.id}`);
      return seed;
    });
    expect(
      seeds.map((seed) => ({
        id: seed.id,
        class: seed.class,
        effect: toolEntryOf(controlPlane, seed.id.slice("tool/".length))
          ?.effectClass,
      }))
    ).toEqual([
      { id: "tool/find-time", class: "behaviour", effect: "read" },
      { id: "tool/business-errand", class: "behaviour", effect: "read" },
      { id: "tool/agent-bots", class: "behaviour", effect: "reversible" },
    ]);
    for (const seed of seeds) {
      expect(seed.tunable ?? []).toEqual([]);
      expect(proposalIssues({ seed, candidate: { ...seed } })).toEqual([]);
      expect(lockedSentencesOf(seed).length).toBeGreaterThan(0);
      // A row that drops the last sentence is refused: only a tunable one may change.
      const last = seed.body.split(/(?<=[.!?])\s+/u).at(-1) ?? "";
      const body = seed.body.replace(` ${last}`, "");
      expect(body).not.toBe(seed.body);
      expect(
        proposalIssues({ seed, candidate: { ...seed, body } }).join("\n")
      ).toContain("only a sentence the seed marks tunable");
    }
  });
});
