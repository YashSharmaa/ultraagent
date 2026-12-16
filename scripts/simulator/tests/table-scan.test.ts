import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { zstdCompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { fieldKeysOf, sealFieldWith } from "@db/sealing/cipher";
import { localSecretEncryptionKey } from "@shared/environment/secret-key";
import {
  bytesHold,
  changedTables,
  rowCounts,
  tablesHolding,
} from "../table-scan";

const word = Buffer.from("PLANTEDWORD");

describe("looking for a word in a row", () => {
  it("finds it as it is", () => {
    expect(bytesHold(Buffer.from(`{"body":"a PLANTEDWORD b"}`), [word])).toBe(
      true
    );
  });

  it("finds it in base64, as a framework's payload keeps it", () => {
    const encoded = Buffer.from("some words, PLANTEDWORD, more words").toString(
      "base64"
    );
    expect(bytesHold(Buffer.from(`{"data":"${encoded}"}`), [word])).toBe(true);
  });

  it("finds it compressed with zstd and then in base64, as a queued job keeps it", () => {
    const encoded = zstdCompressSync(
      Buffer.from("some words, PLANTEDWORD, more words")
    ).toString("base64");
    expect(bytesHold(Buffer.from(`{"data":"${encoded}"}`), [word])).toBe(true);
  });

  it("does not make one up", () => {
    const encoded = Buffer.from(
      "nothing of the sort at all, not here"
    ).toString("base64");
    expect(bytesHold(Buffer.from(`{"data":"${encoded}"}`), [word])).toBe(false);
  });

  it("finds it inside a field sealed at rest, opened with the key the lane's server sealed under (DAR10)", () => {
    const sealed = sealFieldWith(
      fieldKeysOf(localSecretEncryptionKey, undefined),
      "conversation_messages.body",
      "some words, PLANTEDWORD, more words"
    );
    expect(sealed).not.toContain("PLANTEDWORD");
    expect(bytesHold(Buffer.from(`{"body":"${sealed}"}`), [word])).toBe(true);
    const other = sealFieldWith(
      fieldKeysOf(localSecretEncryptionKey, undefined),
      "work_drafts.body",
      "nothing of the sort at all"
    );
    expect(bytesHold(Buffer.from(`{"body":"${other}"}`), [word])).toBe(false);
  });

  it("counts a field seal it cannot open as holding the word, and never calls it empty", () => {
    const sealed = sealFieldWith(
      fieldKeysOf(randomBytes(32).toString("base64"), undefined),
      "conversation_messages.body",
      "nothing of the sort at all"
    );
    expect(bytesHold(Buffer.from(`{"body":"${sealed}"}`), [word])).toBe(true);
  });
});

function fakeSql(statement: string) {
  if (statement.includes("information_schema.columns")) {
    return "public|notes|body|text\npublic|notes|blob|bytea\nworkflow|runs|input|jsonb";
  }
  if (statement.includes('"public"."notes"')) {
    return `{"body":"hello","blob":"${Buffer.from("x PLANTEDWORD y z z z z z z z z").toString("base64")}"}`;
  }
  if (statement.includes('"workflow"."runs"')) return `{"input":{"a":1}}`;
  throw new Error(`Unexpected: ${statement}`);
}

function countsOf(first: number, second: number) {
  return rowCounts((statement) =>
    statement.includes("information_schema.tables")
      ? "public.a\npublic.b\nworkflow.c"
      : `public.a ${String(first)}\npublic.b ${String(second)}`
  );
}

describe("looking through a database", () => {
  it("names the table that holds it, in any schema, reading a bytea as base64", () => {
    expect(tablesHolding(fakeSql, ["PLANTEDWORD"])).toEqual(["public.notes"]);
    expect(tablesHolding(fakeSql, ["NOTTHERE"])).toEqual([]);
  });

  it("says which tables changed, and by how much", () => {
    expect(changedTables(countsOf(1, 2), countsOf(1, 5))).toEqual([
      { table: "public.b", by: 3 },
    ]);
    expect(changedTables(countsOf(1, 2), countsOf(1, 2))).toEqual([]);
  });
});

/** Every lane and helper under scripts/, as source, but this scan and the tests. */
function laneSources(folder = "scripts"): { path: string; text: string }[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      return entry.name === "tests" || entry.name === "node_modules"
        ? []
        : laneSources(path);
    }
    return entry.name.endsWith(".ts") &&
      path !== "scripts/simulator/table-scan.ts"
      ? [{ path, text: readFileSync(path, "utf8") }]
      : [];
  });
}

describe("the one scan of every table (DAR10)", () => {
  it("is this one: no lane reads every table's rows for a word with a scan of its own", () => {
    // A lane's own copy saw base64 and zstd but no field seal, so its "nothing is kept" checks
    // passed on words kept in the transcript, which holds only ciphertext (e2e-gate's card checks).
    const everyTable =
      /information_schema\.columns where table_schema not in \('pg_catalog','information_schema'\)/u;
    const everyRow = /row_to_json\(x\) from \(select \$\{select\}/u;
    const ownScans = laneSources()
      .filter(({ text }) => everyTable.test(text) && everyRow.test(text))
      .map(({ path }) => path);
    expect(ownScans).toEqual([]);
  });

  it("is this one: no new lane looks for a word in a plain dump of the database, which sees into no seal (SXR3I-91)", () => {
    // `pg_dump --data-only` prints a sealed field as its ciphertext and a bytea as hex, so a word
    // looked for there is missed wherever it is sealed or encoded: e2e-ops' control found the
    // turn's words in no table once the transcript was sealed, and the rule above never saw a
    // dump. These lanes still search one; each moves to `tablesHolding`, as e2e-speed's cancelled
    // reply check has (SXR3I-99), and the list may only shrink.
    const stillDumping = [
      "scripts/e2e-live.ts",
      "scripts/e2e-sim.ts",
      "scripts/e2e-telegram.ts",
    ];
    const plainDumps = laneSources()
      .filter(
        ({ text }) =>
          text.includes('"pg_dump"') && text.includes('"--data-only"')
      )
      .map(({ path }) => path)
      .toSorted();
    expect(plainDumps).toEqual(stillDumping);
  });
});
