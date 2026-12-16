/**
 * Column types that keep a field sealed at rest (decisions DAR1 to DAR12). A column built here is
 * written only in its sealed form and read back as its words by every query that names it through
 * Drizzle, a select, a `returning()` or a relational read alike, so no call site seals or opens
 * anything itself (`db/sealing/cipher.ts`).
 *
 * What SQL can no longer do on such a column: search, compare or take apart its words in the
 * database. A query that needs that reads the rows and does it in code (a search of their own
 * messages, a forget, a password taken out), or keeps a keyed hash beside the field where a lookup
 * needs equality (`db/sealing/lookup.ts`). `db/tests/fields-at-rest.test.ts` holds that no query
 * of ours reaches into one in SQL.
 *
 * The stored forms are worked out by the functions below, with the keys given, so the pass that
 * seals rows from before (`db/services/fields-at-rest.ts`) writes exactly what a column would.
 *
 * A read through a column fails closed: a value no key given opens throws `FieldUnopenedError`,
 * and so does the whole query it is in. Where one row must not stop the rest (a deletion, a
 * retention batch, a forget, a search, an export, a sweep across many people), the query reads the
 * column through `openedOrNot`, and each row's value comes back as its words or as unopened.
 */
import { sql } from "drizzle-orm";
import type { Column, DriverValueDecoder, SQL } from "drizzle-orm";
import { customType } from "drizzle-orm/pg-core";
import { z } from "zod";
import { jsonObjectSchema, jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import type { FieldKeys, SealedField } from "./cipher";
import {
  deploymentFieldKeys,
  FieldUnopenedError,
  isSealedValue,
  openFieldWith,
  sealFieldWith,
} from "./cipher";

/** One value in the sealed form, as a jsonb column keeps it: a JSON string. */
export const sealedValueSchema = z.string().refine(isSealedValue);

/** Where a partly sealed value keeps its sealed parts. */
export const sealedPartsKey = "sealed";

/** A partly sealed object as stored: its parts sealed together, the rest as they are. */
export const sealedPartsSchema = z
  .object({ [sealedPartsKey]: sealedValueSchema })
  .catchall(jsonValueSchema);

/** Words as JSON text, read back into a JSON value: what was sealed is what comes out. */
function jsonFrom(text: string): JsonValue {
  return jsonValueSchema.parse(JSON.parse(text));
}

/** A whole JSON value, sealed, from its JSON text: the JSON text of one string in the sealed form. */
export function sealedJsonText(
  keys: FieldKeys,
  field: SealedField,
  json: string
) {
  return JSON.stringify(sealFieldWith(keys, field, json));
}

/** A whole JSON value as stored, opened: one from before sealing began is still its JSON. */
export function openedJsonValue(
  keys: FieldKeys,
  field: SealedField,
  stored: JsonValue
): JsonValue {
  const sealed = sealedValueSchema.safeParse(stored);
  return sealed.success
    ? jsonFrom(openFieldWith(keys, field, sealed.data))
    : stored;
}

/**
 * An object with the listed keys sealed together under `sealed` and the rest kept as they are, as
 * JSON text, from the object's own JSON text. Only an object, and one with no key of that name.
 */
export function sealedPartsText(
  keys: FieldKeys,
  field: SealedField,
  parts: readonly string[],
  json: string
) {
  const value = jsonObjectSchema.parse(JSON.parse(json));
  if (Object.hasOwn(value, sealedPartsKey)) {
    throw new TypeError(
      `${field} keeps an object without a key named "${sealedPartsKey}".`
    );
  }
  const kept: JsonObject = {};
  const sealed: JsonObject = {};
  for (const [key, part] of Object.entries(value)) {
    if (parts.includes(key)) sealed[key] = part;
    else kept[key] = part;
  }
  return JSON.stringify(
    Object.keys(sealed).length === 0
      ? kept
      : {
          ...kept,
          [sealedPartsKey]: sealFieldWith(keys, field, JSON.stringify(sealed)),
        }
  );
}

/** A partly sealed object as stored, opened: one from before sealing began is as it was. */
export function openedPartsValue(
  keys: FieldKeys,
  field: SealedField,
  stored: JsonValue
): JsonValue {
  const parts = sealedPartsSchema.safeParse(stored);
  if (!parts.success) return stored;
  const { [sealedPartsKey]: sealed, ...kept } = parts.data;
  const opened = jsonObjectSchema.parse(
    JSON.parse(openFieldWith(keys, field, sealed))
  );
  return { ...kept, ...opened };
}

/** Words in a text column (or each element of a text array): sealed going in, words coming out. */
export function sealedText(field: SealedField) {
  return customType<{ data: string; driverData: string }>({
    dataType: () => "text",
    toDriver: (value) => sealFieldWith(deploymentFieldKeys(), field, value),
    fromDriver: (value) => openFieldWith(deploymentFieldKeys(), field, value),
  });
}

/** A jsonb column whose whole value is sealed: kept as one JSON string in the sealed form. */
export function sealedJson(field: SealedField) {
  return customType<{ data: unknown; driverData: unknown }>({
    dataType: () => "jsonb",
    toDriver: (value) =>
      sealedJsonText(deploymentFieldKeys(), field, JSON.stringify(value)),
    fromDriver: (value) =>
      openedJsonValue(
        deploymentFieldKeys(),
        field,
        jsonValueSchema.parse(value)
      ),
  });
}

/**
 * A jsonb column whose listed keys are sealed together and the rest kept as they are, for a value
 * whose times and codes a query reads in SQL while its words must not be readable there: a held
 * send's `retryAt` and why it rides stay, its bubbles go sealed.
 */
export function sealedJsonParts(field: SealedField, parts: readonly string[]) {
  return customType<{ data: unknown; driverData: unknown }>({
    dataType: () => "jsonb",
    toDriver: (value) =>
      sealedPartsText(
        deploymentFieldKeys(),
        field,
        parts,
        JSON.stringify(value)
      ),
    fromDriver: (value) =>
      openedPartsValue(
        deploymentFieldKeys(),
        field,
        jsonValueSchema.parse(value)
      ),
  });
}

/**
 * One value of a sealed column as a read row by row sees it (decision DAR13): its words, or that
 * no key given opens it, with why and with its stored form, which is never words.
 */
export type OpenedOrNot<TWords, TStored> =
  | { readonly opened: true; readonly words: TWords }
  | {
      readonly opened: false;
      readonly why: FieldUnopenedError;
      readonly stored: TStored;
    };

/** A nullable column's null, which no decoder is given. */
type NullOf<TColumn extends Column> = TColumn["_"]["notNull"] extends true
  ? never
  : null;

/**
 * A sealed column read so that a value no key given opens is that row's own, and not the whole
 * query's (DAR13): a value under a key this deployment no longer has (a previous key dropped
 * before the pass was done with it, a backup restored after a rotation) or one changed since it
 * was sealed must not stop a deletion, a retention batch, a forget, a search, an export or a sweep
 * for everyone else. Each value comes back as its words, opened exactly as its column opens it, or
 * as unopened, and the caller says what that row's loss means; nothing here shows it as words.
 */
export function openedOrNot<TColumn extends Column>(
  column: TColumn
): SQL<
  | OpenedOrNot<TColumn["_"]["data"], TColumn["_"]["driverParam"]>
  | NullOf<TColumn>
> {
  const decoder: DriverValueDecoder<
    OpenedOrNot<TColumn["_"]["data"], TColumn["_"]["driverParam"]>,
    TColumn["_"]["driverParam"]
  > = {
    mapFromDriverValue: (stored) => {
      try {
        // SAFETY: the column's own decoder makes its data from its driver value, as every Drizzle
        // read of that column does, and its data type is the column's own (`$type` included).
        const words = column.mapFromDriverValue(stored) as TColumn["_"]["data"];
        return { opened: true, words };
      } catch (cause) {
        if (!(cause instanceof FieldUnopenedError)) throw cause;
        return { opened: false, why: cause, stored };
      }
    },
  };
  return sql`${column}`.mapWith(decoder);
}
