/**
 * What a real-stack lane reads of a field sealed at rest (decisions DAR1 to DAR10): the database
 * holds only ciphertext there, so a lane that asked SQL for a message's words, or counted the rows
 * that `LIKE` them, now reads the stored values and opens them here, with the key its own server
 * sealed under, as the server itself would. A check that matched in SQL would match nothing and
 * pass on anything, so every "nothing was kept" count of a lane goes through this.
 *
 * A lane's server given no key is a development server, which seals under local development's own
 * default (`env.ts`), and that is the key used unless the lane says it gave another. A sealed value
 * none of the keys opens throws: a lane never guesses at what a row holds.
 */
import { z } from "zod";
import { jsonValueSchema } from "../../core/control-plane/types.ts";
import {
  fieldKeysOf,
  isSealedValue,
  openFieldWith,
  sealedFields,
} from "../../db/sealing/cipher.ts";
import { localSecretEncryptionKey } from "../../shared/environment/secret-key.ts";

/** The made-up key the simulator's servers are given (`e2e-sim` and its phone test), built here. */
export const simulatorSealKey = Buffer.alloc(32, 7).toString("base64");

/**
 * The keys a lane's server seals under: local development's own, which a development server given
 * none uses, and the simulator's made-up one. A wrong key opens nothing, so trying both is safe.
 */
export const laneSealKeys: readonly string[] = [
  localSecretEncryptionKey,
  simulatorSealKey,
];

/** One stored value's words, opened under whichever key and field it was sealed with. */
export function openedStored(
  stored: string,
  keys: readonly string[] = laneSealKeys
) {
  if (!isSealedValue(stored)) return stored;
  for (const key of keys) {
    for (const field of sealedFields) {
      try {
        return openFieldWith(fieldKeysOf(key, undefined), field, stored);
      } catch {
        // Not this key's or not this field's: the next.
      }
    }
  }
  throw new Error(
    "A value sealed at rest opens under none of this lane's keys."
  );
}

/**
 * Each row of a query that selects one `to_jsonb(<column>)` per row, as psql's unaligned output
 * gives it, opened: a text column's words, or a jsonb column's value as JSON text.
 */
export function openedRows(
  output: string,
  keys: readonly string[] = laneSealKeys
) {
  return output
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const value = jsonValueSchema.parse(JSON.parse(line));
      const text = z.string().safeParse(value);
      return text.success
        ? openedStored(text.data, keys)
        : JSON.stringify(value);
    });
}

/**
 * How many of those rows hold any of the words, as `LIKE '%words%'` matched them before sealing,
 * or `ILIKE` with `anyCase`.
 */
export function rowsHolding(
  output: string,
  words: readonly string[],
  options: {
    readonly anyCase?: boolean | undefined;
    readonly keys?: readonly string[] | undefined;
  } = {}
) {
  const folded = (text: string) =>
    options.anyCase === true ? text.toLowerCase() : text;
  return openedRows(output, options.keys).filter((text) =>
    words.some((word) => folded(text).includes(folded(word)))
  ).length;
}
