/**
 * Which tables hold a word, in every schema, looking inside what a framework or a library keeps
 * encoded, and inside every field sealed at rest (DAR10), opened with the keys the lane's own
 * server sealed under. A scan that cannot see into base64, zstd or a field seal would pass on
 * exactly the tables most likely to be holding something, so this is what every "nothing is left"
 * check goes through. A field seal none of the keys opens counts as holding the word: a scan never
 * calls a row empty that it could not read.
 */
import { zstdDecompressSync } from "node:zlib";
import { laneSealKeys, openedStored } from "../lib/sealed-reads.ts";

const zstdMagic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const deepestLook = 4;
/** A field's sealed form, wherever it sits in a row's JSON. */
const fieldSeal = /sf1\.[0-9a-f]{8}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}/gu;

/** Whether a field seal in these bytes holds any of the words, or could not be opened. */
function sealsHold(
  buffer: Buffer,
  words: readonly Buffer[],
  keys: readonly string[],
  depth: number
) {
  return (
    buffer
      .toString("latin1")
      .match(fieldSeal)
      ?.some((sealed) => {
        let opened: string;
        try {
          opened = openedStored(sealed, keys);
        } catch {
          return true;
        }
        return bytesHold(Buffer.from(opened), words, depth + 1, keys);
      }) ?? false
  );
}

/** Whether these bytes hold any of the words, as they are or once decoded or opened. */
export function bytesHold(
  buffer: Buffer,
  words: readonly Buffer[],
  depth = 0,
  keys: readonly string[] = laneSealKeys
): boolean {
  if (words.some((word) => buffer.includes(word))) return true;
  if (depth > deepestLook) return false;
  if (sealsHold(buffer, words, keys, depth)) return true;
  const frame = buffer.indexOf(zstdMagic);
  if (frame >= 0 && frame < 16) {
    try {
      if (
        bytesHold(zstdDecompressSync(buffer.subarray(frame)), words, depth + 1)
      ) {
        return true;
      }
    } catch {
      // Not really compressed.
    }
  }
  return (
    buffer
      .toString("latin1")
      .match(/[A-Za-z0-9+/]{20,}={0,2}/gu)
      ?.some((encoded) =>
        bytesHold(Buffer.from(encoded, "base64"), words, depth + 1, keys)
      ) ?? false
  );
}

/**
 * Every table in every schema that holds any of these words, by `schema.table`. `keys` are the
 * ones the lane's server sealed under: local development's own unless the lane gave it another.
 */
export function tablesHolding(
  sql: (statement: string) => string,
  markers: readonly string[],
  keys: readonly string[] = laneSealKeys
) {
  const words = markers.map((marker) => Buffer.from(marker));
  const columns = sql(
    "select table_schema || '|' || table_name || '|' || column_name || '|' || udt_name from information_schema.columns where table_schema not in ('pg_catalog','information_schema')"
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("|"));
  const tables = [
    ...new Set(
      columns.map(([schema, table]) => `${schema ?? ""}|${table ?? ""}`)
    ),
  ];
  const found: string[] = [];
  for (const key of tables) {
    const [schema, table] = key.split("|");
    const select = columns
      .filter(([owner, name]) => owner === schema && name === table)
      .map(([, , column, type]) =>
        type === "bytea"
          ? `translate(encode("${column ?? ""}", 'base64'), E'\\n', '') as "${column ?? ""}"`
          : `"${column ?? ""}"`
      )
      .join(",");
    const rows = sql(
      `select row_to_json(x) from (select ${select} from "${schema ?? ""}"."${table ?? ""}") x`
    )
      .split("\n")
      .filter(Boolean);
    if (rows.some((row) => bytesHold(Buffer.from(row), words, 0, keys))) {
      found.push(`${schema ?? ""}.${table ?? ""}`);
    }
  }
  return found;
}

/** How many rows every table in every schema has, as `schema.table count`, sorted. */
export function rowCounts(
  sql: (statement: string) => string,
  leaveOut: (table: string) => boolean = () => false
) {
  const tables = sql(
    "select table_schema || '.' || table_name from information_schema.tables where table_schema not in ('pg_catalog','information_schema') and table_type = 'BASE TABLE' order by 1"
  )
    .split("\n")
    .filter((table) => table !== "" && !leaveOut(table));
  return new Map(
    sql(
      tables
        .map((table) => {
          const [schema, name] = table.split(".");
          return `select '${table}' || ' ' || count(*) from "${schema ?? ""}"."${name ?? ""}"`;
        })
        .join(" union all ")
    )
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [table = "", count = "0"] = line.split(" ");
        return [table, Number(count)] as const;
      })
  );
}

/** Which tables changed between two counts, with by how much. */
export function changedTables(
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>
) {
  return [...after.entries()].flatMap(([table, count]) => {
    const was = before.get(table) ?? 0;
    return count === was ? [] : [{ table, by: count - was }];
  });
}
