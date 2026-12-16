/**
 * Why this test exists (decision RSA81): in one round three cold checks each found one more field
 * through which a worker's own words reached a person with nothing reading them against the job's
 * planted pages: a document's heading and title, a gap, a routine's prose. Each was fixed where it
 * surfaced and the next check found the next. The exit check (`core/judge/exit.ts`) is the one
 * function such words pass; this test is what ends the pattern: it reads every string field of the
 * types a worker's words travel in, from their own source, and FAILS when one is added without a
 * row in the census (`core/orchestration/exit-census.ts`) saying where it is said and how it is
 * checked. A row whose field is gone fails too, so the table stays true. A row marked `under`
 * covers every field beneath it, which is honest only because the exit check walks every string a
 * value holds (`stringsIn`), whatever its name.
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { reportOptionsInput } from "@agent/lib/cards/report";
import { reportFindingsInput } from "@agent/tools/report_findings";
import { pageInputSchema } from "@core/pages/model";
import { censusWalked, exitCensus } from "@core/orchestration/exit-census";
import type { CensusType } from "@core/orchestration/exit-census";
import {
  keptOptionsSchema,
  workerReportSchema,
} from "@core/orchestration/report";
import { reportOutcomeSchema } from "@core/orchestration/routine";

/** Every `z.string()` a schema holds, by path; enums, literals and numbers are codes, not words. */
function stringPaths(schema: z.core.$ZodType, path = ""): readonly string[] {
  const at = (key: string) => (path === "" ? key : `${path}.${key}`);
  if (schema instanceof z.ZodString) return [path];
  if (schema instanceof z.ZodObject) {
    return Object.entries(schema.shape).flatMap(([key, value]) =>
      value instanceof z.ZodType ? stringPaths(value, at(key)) : []
    );
  }
  if (schema instanceof z.ZodArray) {
    return stringPaths(schema.element, `${path}[]`);
  }
  if (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodDefault ||
    schema instanceof z.ZodReadonly
  ) {
    return stringPaths(schema.unwrap(), path);
  }
  if (schema instanceof z.ZodPipe) return stringPaths(schema.in, path);
  if (schema instanceof z.ZodUnion) {
    return schema.options.flatMap((option) => stringPaths(option, path));
  }
  if (schema instanceof z.ZodLazy) return stringPaths(schema.unwrap(), path);
  // The third cold check (RSA84): a record's values, a tuple's items, an intersection's sides and a
  // caught or non-optional value hold words as an object's fields do; the walker returned none.
  if (schema instanceof z.ZodRecord) {
    return stringPaths(schema.valueType, `${path}{}`);
  }
  if (schema instanceof z.ZodTuple) {
    const { items, rest } = schema.def;
    return [
      ...items.flatMap((item, place) =>
        stringPaths(item, `${path}[${String(place)}]`)
      ),
      ...(rest === null ? [] : stringPaths(rest, `${path}[]`)),
    ];
  }
  if (schema instanceof z.ZodIntersection) {
    return [
      ...stringPaths(schema.def.left, path),
      ...stringPaths(schema.def.right, path),
    ];
  }
  if (schema instanceof z.ZodCatch || schema instanceof z.ZodNonOptional) {
    return stringPaths(schema.unwrap(), path);
  }
  // A string format is no `ZodString` in this zod: a date or time in ISO form is a code, and any
  // other (an address, an email) holds words a page or a worker chose, so it is a field.
  if (schema instanceof z.ZodStringFormat) {
    return schema instanceof z.ZodISODate ||
      schema instanceof z.ZodISODateTime ||
      schema instanceof z.ZodISOTime ||
      schema instanceof z.ZodISODuration
      ? []
      : [path];
  }
  // A value of any shape may hold words: it is a field of its own.
  if (schema instanceof z.ZodAny || schema instanceof z.ZodUnknown) {
    return [path];
  }
  // Codes and figures hold no words. Anything else is a shape this walker does not know yet, and
  // it fails here rather than read as holding none.
  if (
    schema instanceof z.ZodEnum ||
    schema instanceof z.ZodLiteral ||
    schema instanceof z.ZodNumber ||
    schema instanceof z.ZodBoolean ||
    schema instanceof z.ZodNull ||
    schema instanceof z.ZodUndefined ||
    schema instanceof z.ZodDate ||
    schema instanceof z.ZodBigInt
  ) {
    return [];
  }
  throw new Error(
    `The census walker does not know the schema at "${path}" (${schema.constructor.name}).`
  );
}

/**
 * Every property of an interface whose type can hold words: a string, or a named type, which a row
 * marked `under` covers. A boolean, a number or `true` alone holds none.
 */
function interfaceFields(file: string, name: string): readonly string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true
  );
  const fields: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) {
      for (const member of node.members) {
        if (!ts.isPropertySignature(member) || member.type === undefined) {
          continue;
        }
        const type = member.type.getText(source);
        // A quoted literal is a code, never words a person reads.
        const words = type
          .replaceAll(/"[^"]*"/gu, "")
          .replaceAll(
            /\b(?:boolean|number|true|false|undefined|readonly)\b/gu,
            ""
          )
          .replaceAll(/[\s|[\]()]/gu, "");
        if (words !== "") fields.push(member.name.getText(source));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return fields;
}

const walked = {
  WorkerReport: () => stringPaths(workerReportSchema),
  ReportOutcome: () => stringPaths(reportOutcomeSchema),
  KeptOptions: () => stringPaths(keptOptionsSchema),
  ReportOptionsInput: () => stringPaths(reportOptionsInput),
  ReportFindingsInput: () => stringPaths(reportFindingsInput),
  CodePageSpec: () => stringPaths(pageInputSchema),
  JudgedResult: () => interfaceFields("db/schema/tasks.ts", "JudgedResult"),
  PendingTaskQuestion: () =>
    interfaceFields("db/schema/tasks.ts", "PendingTaskQuestion"),
} satisfies Record<(typeof censusWalked)[number], () => readonly string[]>;

const rowsOf = (type: CensusType) =>
  exitCensus.filter((row) => row.type === type);

/** A field is covered by its own row, or by a row marked `under` that it lies beneath. */
const covered = (type: CensusType, field: string) =>
  rowsOf(type).some(
    (row) =>
      row.field === field ||
      (row.under === true &&
        (field.startsWith(`${row.field}.`) ||
          field.startsWith(`${row.field}[]`)))
  );

describe("the census of a worker's words (RSA81)", () => {
  it.each(censusWalked)(
    "%s: every string field has a row saying how it is checked",
    (type) => {
      const fields = walked[type]();
      expect(fields.length).toBeGreaterThan(0);
      expect(fields.filter((field) => !covered(type, field))).toEqual([]);
    }
  );

  it.each(censusWalked)("%s: every row names a field it still has", (type) => {
    const fields = walked[type]();
    const stale = rowsOf(type).filter(
      (row) =>
        !fields.some(
          (field) =>
            field === row.field ||
            field.startsWith(`${row.field}.`) ||
            field.startsWith(`${row.field}[]`)
        )
    );
    expect(stale.map(({ field }) => field)).toEqual([]);
  });

  // The third cold check (2026-12-04) read the census from the tools a worker can call: two more
  // routes carry a worker's own words to a person with no row and no check. A connector worker's
  // `report_findings` item title, kept where most of its words are in the mail it cites, is said
  // in a chain's tell, written as a reminder's words and a calendar event's title
  // (`agent/lib/errands/conductor.ts` itemLines, `agent/lib/errands/act.ts`; the planted case is
  // pinned in tests/agent/errands/chains.test.ts). A code job's `hand_back_page` spec, every heading
  // and block of words the code agent wrote, is put up as their page, checked for its shape alone
  // (`core/compute/code-page.ts`), though a code job can bring a page's file or their mail in
  // (JDG7). Was pinned until each had its rows (known issues RSA84-findings and RSA84-code-page);
  // since RSA85 both types are walked from their own source, and every field has a row.
  it("has rows for a finding's title and a code page's words", () => {
    const fields = new Set(exitCensus.map(({ field }) => field));
    expect(fields).toContain("items[].title");
    expect(fields).toContain("sections[].blocks[].text");
  });

  it("names a known issue for every field not yet checked", () => {
    for (const row of exitCensus.filter(({ check }) => check === "open")) {
      expect(row.how).toMatch(/known issue RSA81-[a-z-]+/u);
    }
  });
});
