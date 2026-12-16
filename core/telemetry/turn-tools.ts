/**
 * How a turn handled tools, as counts and closed codes (TOOL-TURN-COUNTS; tool-use review item 4;
 * decision IN16). Two pure parts, with no word of anyone's in either:
 *
 * - **A fault on the route model's stream.** The AI SDK marks a tool call `invalid` when the model
 *   named a tool the call did not offer, or wrote input that is not JSON or does not fit the tool's
 *   schema, and writes the tool error itself; eve skips such a call, so it never settles as a call
 *   and no hook sees it (eve rc.8, `harness/tool-call-input-errors`). So the route model's stream is
 *   where it is counted: each `tool-call` part against the tools the call offered.
 * - **The settled turn's row**: the path it took, the families offered and called as bit masks over
 *   the usage families, the calls, the faults, the results parked and the largest one's size.
 *
 * The schema check is the AI SDK's own idea of a fit, in part: required keys, each value's JSON
 * type, an `enum`, `additionalProperties: false`, nested objects and array items to a fixed depth.
 * A violation it cannot see (a pattern, a format, a bound) is the AI SDK's alone, so this count is a
 * floor for invalid input, never more than what happened.
 */
import { z } from "zod";
import { jsonObjectSchema, jsonValueSchema } from "../control-plane/types";
import type { JsonValue } from "../control-plane/types";
import { ownEntry } from "../control-plane/decide";
import type { TurnPath } from "./counters";

/** What can be wrong with a tool call the model wrote, before anything runs. */
export type ToolCallFault = "unknown_name" | "invalid_input";

/** A tool's input schema, as much of a JSON Schema as the fit below reads. */
const inputSchemaPart = z.looseObject({
  type: z.union([z.string(), z.array(z.string())]).optional(),
  required: z.array(z.string()).optional(),
  properties: z.record(z.string(), jsonValueSchema).optional(),
  additionalProperties: z.json().optional(),
  items: z.json().optional(),
  enum: z.array(jsonValueSchema).optional(),
});

/** Each JSON type a schema can name, as the value that fits it. */
const jsonTypes = {
  null: z.null(),
  boolean: z.boolean(),
  integer: z.number().int(),
  number: z.number(),
  string: z.string(),
  array: z.array(jsonValueSchema),
  object: jsonObjectSchema,
} as const;

/** How deep the fit looks. A schema nested deeper is the AI SDK's alone to judge. */
const deepest = 8;

function typeFits(value: JsonValue, type: string | readonly string[]) {
  const allowed: readonly string[] = [type].flat();
  return allowed.some((one) => {
    const fit = ownEntry(jsonTypes, one);
    // A type this fit does not know is the AI SDK's to judge.
    return fit === undefined || fit.safeParse(value).success;
  });
}

function fits(
  value: JsonValue,
  schema: JsonValue | undefined,
  depth: number
): boolean {
  const part = inputSchemaPart.safeParse(schema);
  if (!part.success || depth > deepest) return true;
  const { type, required, properties = {}, additionalProperties } = part.data;
  if (type !== undefined && !typeFits(value, type)) return false;
  if (
    part.data.enum !== undefined &&
    !part.data.enum.some(
      (option) => JSON.stringify(option) === JSON.stringify(value)
    )
  ) {
    return false;
  }
  const object = jsonObjectSchema.safeParse(value);
  if (object.success) {
    for (const key of required ?? []) {
      if (!Object.hasOwn(object.data, key)) return false;
    }
    for (const [key, item] of Object.entries(object.data)) {
      const inner = ownEntry(properties, key);
      if (inner !== undefined) {
        if (!fits(item, inner, depth + 1)) return false;
      } else if (additionalProperties === false) {
        return false;
      }
    }
  }
  const array = z.array(jsonValueSchema).safeParse(value);
  if (array.success) {
    return array.data.every((item) => fits(item, part.data.items, depth + 1));
  }
  return true;
}

/** The input a model wrote, read as JSON: empty reads as `{}`, as the AI SDK reads it. */
function inputOf(text: string): JsonValue | undefined {
  if (text.trim() === "") return {};
  try {
    const parsed = jsonValueSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What is wrong with one tool call the model wrote, if anything: a name the call did not offer, or
 * input that is not a JSON object fitting the offered tool's schema. The vendor's part and the
 * offered schemas are read here, where they arrive from the stream: the input as the text it was
 * written as (or a value a vendor already parsed), each schema as JSON. `offered` maps each offered
 * name to its schema, undefined where none was given. Never looks at what the input says, only at
 * its shape.
 */
export function toolCallFaultOf(
  call: { readonly toolName: string; readonly input: unknown },
  offered: ReadonlyMap<string, unknown>
): ToolCallFault | undefined {
  if (!offered.has(call.toolName)) return "unknown_name";
  const text = z.string().safeParse(call.input);
  const input = text.success
    ? inputOf(text.data)
    : jsonValueSchema.safeParse(call.input).data;
  if (input === undefined || !jsonObjectSchema.safeParse(input).success) {
    return "invalid_input";
  }
  const schema = jsonValueSchema.safeParse(offered.get(call.toolName));
  return fits(input, schema.success ? schema.data : undefined, 0)
    ? undefined
    : "invalid_input";
}

/** The largest result a turn parked or kept, by size in characters. */
const largestResultBuckets = ["lt_8k", "lt_32k", "lt_64k", "ge_64k"] as const;

function largestResultBucketOf(chars: number) {
  if (chars < 8000) return "lt_8k" as const;
  if (chars < 32_000) return "lt_32k" as const;
  if (chars < 64_000) return "lt_64k" as const;
  return "ge_64k" as const;
}

/** Which providers a person has connected, as one closed code (tool-use review item 3). */
const connectionStates = [
  "none",
  "google",
  "microsoft",
  "both",
  "other",
] as const;
type ConnectionState = (typeof connectionStates)[number];

/** A bit for each family, in the order of the usage table's own list, so a mask reads the same everywhere. */
function familyMaskOf(
  families: Iterable<string | undefined>,
  order: readonly string[]
) {
  let mask = 0;
  for (const family of families) {
    if (family === undefined) continue;
    const bit = order.indexOf(family);
    if (bit >= 0 && bit < 31) mask |= 1 << bit;
  }
  return mask;
}

/** The families a mask holds, back in the usage table's order. */
export function familiesOfMask(mask: number, order: readonly string[]) {
  return order.filter((_, bit) => bit < 31 && (mask & (1 << bit)) !== 0);
}

/** One settled turn's row, as `turn_tool_counts` keeps it. */
export interface TurnToolCounts {
  readonly path: TurnPath | undefined;
  readonly modelCalls: number;
  readonly toolCalls: number;
  readonly familiesOffered: number;
  readonly familiesCalled: number;
  readonly invalidInput: number;
  readonly unknownName: number;
  readonly notGranted: number;
  readonly parked: number;
  readonly largestResult: (typeof largestResultBuckets)[number] | undefined;
  readonly connections: ConnectionState | undefined;
  readonly capHit: boolean;
  readonly rerunWithTools: boolean;
}

/**
 * The row for a settled turn, from what the turn already knows: the tools it was offered and
 * called by name (their families come from the usage table, through `familyOf`), the faults the
 * stream counted, the results parked and their sizes, and its tags. Names go in and only masks and
 * counts come out.
 */
export function turnToolCountsOf(input: {
  readonly path?: TurnPath | undefined;
  readonly offered: readonly string[];
  readonly called: readonly string[];
  readonly familyOf: (tool: string) => string | undefined;
  readonly families: readonly string[];
  readonly modelCalls?: number | undefined;
  readonly faults?: readonly ToolCallFault[] | undefined;
  readonly notGranted?: number | undefined;
  readonly parkedSizes?: readonly number[] | undefined;
  readonly connections?: ConnectionState | undefined;
  readonly capHit?: boolean | undefined;
  readonly rerunWithTools?: boolean | undefined;
}): TurnToolCounts {
  const faults = input.faults ?? [];
  const parked = input.parkedSizes ?? [];
  const largest = parked.length === 0 ? undefined : Math.max(...parked);
  return {
    path: input.path,
    modelCalls: Math.max(0, Math.floor(input.modelCalls ?? 0)),
    toolCalls: input.called.length,
    familiesOffered: familyMaskOf(
      input.offered.map((tool) => input.familyOf(tool)),
      input.families
    ),
    familiesCalled: familyMaskOf(
      input.called.map((tool) => input.familyOf(tool)),
      input.families
    ),
    invalidInput: faults.filter((fault) => fault === "invalid_input").length,
    unknownName: faults.filter((fault) => fault === "unknown_name").length,
    notGranted: Math.max(0, Math.floor(input.notGranted ?? 0)),
    parked: parked.length,
    largestResult:
      largest === undefined ? undefined : largestResultBucketOf(largest),
    connections: input.connections,
    capHit: input.capHit ?? false,
    rerunWithTools: input.rerunWithTools ?? false,
  };
}

/** How many bits a mask has set: the number of families it names. */
export function familyCountOf(mask: number) {
  let count = 0;
  for (let rest = mask; rest !== 0; rest &= rest - 1) count += 1;
  return count;
}
