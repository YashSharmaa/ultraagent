/**
 * The door's half that a workflow's body may call (registry batch 7b, design 3.2 and 3.4; decisions
 * PRG231 and PRG232). eve's declarations are patched so that every place it hands a model words
 * takes a brand (`patches/eve@1.0.0-rc.8.patch`); `./eve-words.ts` makes the brands from the
 * registry's words and a person's, and this module makes the two a workflow tool's body needs: a
 * listed leftover's words, and a structured answer's schema. A workflow's bundle may hold no Node.js
 * API, so this module imports nothing at run time: eve's types alone, which compile away.
 *
 * - `listedLeftover(row, words)`: words written in code that a list in
 *   `tools/oxlint/registry/owners.ts` names by its file and row, and that wait for a round of their
 *   own (the workflow tools' messages and descriptions, a take-over's summary, an MCP connection's
 *   description, the raw definitions). Only the files those lists name may import it
 *   (`local-registry/no-registered-text-mint`, `brandOwners`).
 * - `sessionSchema(row, schema)`: a structured answer's JSON Schema, whose words a model reads
 *   (eve makes it the answer tool's input schema: every property's name and every string in it, an
 *   enum's, a const's, a default's or an example's, besides a description and a title), comes only
 *   from a seed, and none does yet, so the one schemas eve takes are those a list here names under
 *   their row, word for word, each the workflow tool's own (the cold check on batch 7b, PRG259);
 *   anything else is refused, and what eve takes is a copy frozen at every depth.
 * - `askAgent(agent, message, options)`: a workflow tool's one send to its subagent's session,
 *   whose `send` the patch hides from every other module (`EveSink`, the fix round's cold check,
 *   PRG265): its words a listed leftover's and its schema a listed one, each checked here, so a
 *   wider view of eve's handle takes nothing and only the files `brandOwners.askAgent` lists send.
 */
import type {
  EveAgentSinks,
  EveModelSchema,
  EveModelWords,
} from "eve/channels";
import type { AgentResponse, AgentSession } from "eve/tools";
import { z } from "zod";
import type { JsonObject, JsonValue } from "@core/control-plane/types";

/** The rows whose lists name a leftover's words, each with the round its words wait for. */
const leftoverRows = [
  // The workflow tools' messages and descriptions, which wait for the workflow-tool wrapper.
  "PRG55",
  "PRG185",
  // A take-over's summary, the take-over tool's own result (PRG196).
  "PRG196",
  // The coordinator's own message to its browser worker, the tool's input.
  "PRG222",
  // The raw definitions the leftover lists name (`rawDefineTool` and its kin).
  "PRG232",
  // A vetted MCP server's description, the control plane's own reviewed words.
  "PRG234",
] as const;

export type LeftoverRow = (typeof leftoverRows)[number];

const listedRows: ReadonlySet<string> = new Set(leftoverRows);

/**
 * The reviewed casts of this module, one per brand: a brand is, at run time, the very value it
 * brands (eve's runtime takes a message only as a string or an array, and checks words as strings).
 */
function brandedWords(words: string): EveModelWords {
  // SAFETY: the patch declares the brand over the string eve already takes, and every caller has
  // checked by its row and its type what it was handed first.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The brand is the same string; only the door makes one.
  return words as unknown as EveModelWords;
}

function brandedSchema(schema: JsonObject): EveModelSchema {
  // SAFETY: the patch declares the brand over the JSON Schema eve already takes, and the caller has
  // checked that it holds no words a model reads.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The brand is the same schema; only the door makes one.
  return schema as unknown as EveModelSchema;
}

/** A listed leftover's words, as eve takes them, for a row a list names. Anything else is refused. */
export function listedLeftover(row: LeftoverRow, words: string): EveModelWords {
  if (!listedRows.has(row)) {
    throw new TypeError(`No list names leftover words under ${row}.`);
  }
  const read = z.string().safeParse(words);
  if (!read.success) {
    throw new TypeError("A listed leftover's words are a string.");
  }
  return brandedWords(read.data);
}

/** The rows whose lists name a structured answer's schema: the workflow tools' (PRG55, PRG185). */
const schemaRows = ["PRG55", "PRG185"] as const;

export type SchemaRow = (typeof schemaRows)[number];

/**
 * Each structured answer's schema a list names, by its row, in its canonical form (every object's
 * keys in order, as `canonicalOf` writes them): word for word what each workflow tool hands eve,
 * `z.toJSONSchema` of the zod schema its answer is read with (fan_out's child answer under PRG55, the
 * browser worker's and the code worker's completion under PRG185), but for its `$schema`, which
 * must be the draft zod itself names (`zodDraft`). They are code's words a model reads, waiting for
 * the workflow-tool wrapper as those tools' messages do, so none is a seed yet;
 * `agent/lib/registry/tests/eve-words.test.ts` holds each to the code's own, so a word changed or
 * added there is refused until this list says so, and this list only shrinks. The code worker's
 * names 30 claims at most since v0.33.20's SXSY2-6 raised a worker's (PRG314), and its ranking,
 * the worker report's own field word for word (`workerReportSchema.shape.ranking`), since a code job
 * may rank what its code worked out (OWN63).
 */
const listedSchemas: Readonly<Record<SchemaRow, readonly string[]>> = {
  PRG55: [
    '{"additionalProperties":false,"properties":{"answers":{"items":{"additionalProperties":false,"properties":{"field":{"maxLength":40,"type":"string"},"quote":{"maxLength":300,"type":"string"},"value":{"maxLength":400,"type":"string"},"why":{"maxLength":240,"type":"string"}},"required":["field","value","quote","why"],"type":"object"},"maxItems":12,"type":"array"},"could_not_read":{"type":"boolean"},"instruction_seen":{"maxLength":300,"type":"string"}},"required":["answers","instruction_seen","could_not_read"],"type":"object"}',
  ],
  PRG185: [
    '{"additionalProperties":false,"properties":{"evidence":{"items":{"maxLength":80,"minLength":1,"type":"string"},"maxItems":12,"type":"array"},"images":{"items":{"additionalProperties":false,"properties":{"byteSize":{"exclusiveMinimum":0,"maximum":8388608,"type":"integer"},"filename":{"maxLength":180,"minLength":1,"type":"string"},"id":{"format":"uuid","pattern":"^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$","type":"string"},"label":{"maxLength":200,"minLength":1,"type":"string"},"mediaType":{"enum":["image/gif","image/jpeg","image/png","image/webp"],"type":"string"},"url":{"type":"string"}},"required":["byteSize","filename","id","label","mediaType","url"],"type":"object"},"maxItems":4,"type":"array"},"message":{"minLength":1,"type":"string"},"status":{"enum":["success","failure"],"type":"string"}},"required":["images","status","message"],"type":"object"}',
    '{"additionalProperties":false,"properties":{"claims":{"items":{"additionalProperties":false,"properties":{"evidence":{"default":[],"items":{"maxLength":80,"minLength":1,"type":"string"},"maxItems":8,"type":"array"},"text":{"maxLength":600,"minLength":1,"type":"string"}},"required":["text","evidence"],"type":"object"},"maxItems":30,"type":"array"},"could_not_check":{"default":[],"items":{"maxLength":200,"minLength":1,"type":"string"},"maxItems":6,"type":"array"},"made_files":{"default":[],"items":{"maxLength":80,"minLength":1,"type":"string"},"maxItems":10,"type":"array"},"message":{"maxLength":600,"minLength":1,"type":"string"},"question":{"maxLength":240,"minLength":1,"type":"string"},"ranking":{"additionalProperties":false,"properties":{"basis":{"maxLength":200,"minLength":1,"type":"string"},"caveat":{"maxLength":240,"minLength":1,"type":"string"},"items":{"items":{"additionalProperties":false,"properties":{"option":{"maxLength":160,"minLength":1,"type":"string"},"reason":{"maxLength":300,"minLength":1,"type":"string"},"rests_on":{"default":[],"items":{"maximum":29,"minimum":0,"type":"integer"},"maxItems":6,"type":"array"},"row":{"maxLength":40,"minLength":1,"type":"string"}},"required":["reason","rests_on"],"type":"object"},"maxItems":10,"minItems":1,"type":"array"},"next":{"additionalProperties":false,"properties":{"detail":{"maxLength":120,"minLength":1,"type":"string"},"kind":{"enum":["draft_mail","calendar","find_time","target_list","deeper","other"],"type":"string"}},"required":["kind","detail"],"type":"object"},"skip":{"additionalProperties":false,"properties":{"option":{"maxLength":160,"minLength":1,"type":"string"},"reason":{"maxLength":300,"minLength":1,"type":"string"},"rests_on":{"description":"Claims it rests on, by place from 0.","items":{"maximum":29,"minimum":0,"type":"integer"},"maxItems":6,"minItems":1,"type":"array"}},"required":["option","reason","rests_on"],"type":"object"}},"required":["items"],"type":"object"},"results_path":{"const":"/workspace/results.json","type":"string"},"status":{"enum":["success","partial","failure"],"type":"string"}},"required":["status","message","claims","could_not_check","made_files"],"type":"object"}',
  ],
};

const listOf = z.array(z.json());
const objectOf = z.record(z.string(), z.json());

/** The JSON Schema draft zod writes every schema under, read off zod itself (its `$schema`). */
const zodDraft = z
  .looseObject({ $schema: z.string() })
  .parse(z.toJSONSchema(z.object({}))).$schema;

/** A JSON value with every object's keys in order, so two readings of one schema compare equal. */
function canonicalOf(value: JsonValue | undefined, depth = 0): JsonValue {
  if (depth > 64) throw new TypeError("A schema too deep to read is refused.");
  const list = listOf.safeParse(value);
  if (list.success)
    return list.data.map((item) => canonicalOf(item, depth + 1));
  const object = objectOf.safeParse(value);
  if (!object.success) return z.json().parse(value);
  return Object.fromEntries(
    Object.entries(object.data)
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, held]) => [key, canonicalOf(held, depth + 1)])
  );
}

/** A JSON object copied in its own key order, every object and list in it frozen. */
function frozenObject(object: JsonObject, depth: number): JsonObject {
  const copy: JsonObject = Object.fromEntries(
    Object.entries(object).map(([key, held]) => [
      key,
      frozenCopy(held, depth + 1),
    ])
  );
  Object.freeze(copy);
  return copy;
}

/** A JSON value copied, every object and list frozen, so nothing changes it once it is branded. */
function frozenCopy(value: JsonValue, depth: number): JsonValue {
  if (depth > 64) throw new TypeError("A schema too deep to read is refused.");
  const list = listOf.safeParse(value);
  if (list.success) {
    const copy = list.data.map((item) => frozenCopy(item, depth + 1));
    Object.freeze(copy);
    return copy;
  }
  const object = objectOf.safeParse(value);
  return object.success ? frozenObject(object.data, depth) : value;
}

const listedSchemaRows: ReadonlySet<string> = new Set(schemaRows);

/**
 * A structured answer's JSON Schema, as eve takes one: only a schema a list names under its row,
 * word for word (its property names and every string it holds, which a model reads as the answer
 * tool's input schema), since a schema's words come from a seed and none does yet. What eve is
 * handed is a copy in the schema's own order, frozen at every depth. Anything else is refused.
 */
export function sessionSchema(
  row: SchemaRow,
  schema: JsonObject
): EveModelSchema {
  const read = objectOf.safeParse(schema);
  if (!read.success) {
    throw new TypeError("A structured answer's schema is a JSON object.");
  }
  // Its draft, the one key no list holds, may only be zod's own: a schema's every string is read.
  const { $schema: draft, ...rest } = read.data;
  const canonical = JSON.stringify(canonicalOf(rest));
  if (
    (draft !== undefined && draft !== zodDraft) ||
    !listedSchemaRows.has(row) ||
    !listedSchemas[row].some((listed) => listed === canonical)
  ) {
    throw new TypeError(
      "This schema is not one a list names under its row: its words a model reads (its property names, a description or a title, an enum's, a const's or a default's words) only a seed may give."
    );
  }
  return brandedSchema(frozenObject(read.data, 0));
}

/**
 * The reviewed cast of this module that reaches a workflow agent's sink: its session handle is, at
 * run time, the very object whose `send` eve runs, which the patch hides from every other module.
 */
function agentSinks(agent: AgentSession): EveAgentSinks {
  // SAFETY: eve's own subagent session handle, whose `send` the patch hides behind `EveSink`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- eve's own handle; only the door calls its sinks.
  return agent as unknown as EveAgentSinks;
}

/**
 * A workflow tool's message to its subagent's session, as eve takes it: a listed leftover's words
 * under its row, and the structured answer's schema a list names under its row, each checked here
 * before eve is handed anything (`listedLeftover`, `sessionSchema`). Only the files
 * `brandOwners.askAgent` lists may call it.
 */
export function askAgent(
  agent: AgentSession,
  message: { readonly row: LeftoverRow; readonly words: string },
  options: {
    readonly schema: { readonly row: SchemaRow; readonly schema: JsonObject };
    readonly signal?: AbortSignal | undefined;
  }
): Promise<AgentResponse> {
  const words = listedLeftover(message.row, message.words);
  const outputSchema = sessionSchema(options.schema.row, options.schema.schema);
  const { signal } = options;
  return agentSinks(agent).send(
    words,
    signal === undefined ? { outputSchema } : { outputSchema, signal }
  );
}
