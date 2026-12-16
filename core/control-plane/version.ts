import { jsonValueSchema } from "./types";
import type { ControlPlane, DataHandling, JsonValue } from "./types";

function canonical(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(canonical);
  if (value instanceof Object) {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, canonical(value[key] ?? null)])
    );
  }
  return value;
}

function hex(word: number) {
  return (word >>> 0).toString(16).padStart(8, "0");
}

/** A compact, stable label for a config. It versions policy, it does not secure it. */
function hashText(text: string) {
  let first = 0xde_ad_be_ef;
  let second = 0x41_c6_ce_57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 2_654_435_761);
    second = Math.imul(second ^ code, 1_597_334_677);
  }
  first =
    Math.imul(first ^ (first >>> 16), 2_246_822_507) ^
    Math.imul(second ^ (second >>> 13), 3_266_489_909);
  second =
    Math.imul(second ^ (second >>> 16), 2_246_822_507) ^
    Math.imul(first ^ (first >>> 13), 3_266_489_909);
  return `${hex(second)}${hex(first)}`;
}

/** The same label for the same JSON, key order aside. It versions, it does not secure. */
export function digestOf(value: JsonValue) {
  return hashText(JSON.stringify(canonical(value)));
}

/**
 * The policy version stored on every decision row. It covers the effective
 * config and the adapter declarations, because either one can change a decision.
 * Key order does not matter.
 */
export function policyVersionOf(
  plane: ControlPlane,
  declarations: readonly DataHandling[]
) {
  const tree = jsonValueSchema.parse(
    JSON.parse(JSON.stringify({ plane, declarations }))
  );
  return `cp-${hashText(JSON.stringify(canonical(tree)))}`;
}
