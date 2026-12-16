/**
 * The selector as the lane map's backtest asks it (AFG34): `pnpm affected:backtest` hands each
 * recorded lane failure here as its cause file and declaration. The change is a meaning-changing
 * edit inside that declaration (a statement at the top of a function's body, a comma expression
 * around an initializer, a member in a class or interface), never a comment, so the unit really
 * differs; a file with no declaration named gets a line appended. One tracer is loaded for the whole
 * run, so the program is read once. The smoke lanes count as picked, since every targeted gate runs
 * them, each with that as its reason. A case with a release range (GTM14) is the release's own
 * change, `base..head` from this repository, planned once for all its cases on the same tracer;
 * a changed declaration this tree no longer has makes that plan wide, so it cannot pass by
 * tracing nothing.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { changesFromGit } from "./git";
import { readLaneHarness, readLaneMap } from "./lane-map";
import type { Plan } from "./plan";
import { selectAffected } from "./plan";
import type { Tracer } from "./trace";
import { createTracer } from "./trace";

const root = process.cwd();
const { scripts } = z
  .object({ scripts: z.record(z.string(), z.string()) })
  .parse(JSON.parse(readFileSync(join(root, "package.json"), "utf8")));
const lanes = Object.keys(scripts)
  .flatMap((name) => /^test:e2e-([a-z0-9-]+)$/u.exec(name)?.[1] ?? [])
  .toSorted();
const laneMap = readLaneMap(join(root, "scripts/lane-map.json"));
const harness = readLaneHarness(root, scripts);
let tracer: Tracer | undefined;

/** The names of a file's top-level functions, variables and classes, in order. */
function topLevelNames(file: string, text: string) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  return source.statements.flatMap((statement) => {
    if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement)) &&
      statement.name !== undefined
    ) {
      return [statement.name.text];
    }
    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations.map((declaration) =>
        declaration.name.getText(source)
      );
    }
    // `export default define(...)`: what eve loads by folder from a tool, skill or hook file.
    return ts.isExportAssignment(statement) ? ["default"] : [];
  });
}

/**
 * The file's text with a change of meaning inside the named top-level declaration. A case that
 * names no declaration holds its cause somewhere in the file, so every top-level function, variable
 * and class changes (the file as a whole), and a file that is not TypeScript gets a line appended.
 */
export function editedInside(
  file: string,
  name: string | undefined,
  text: string
) {
  if (!/\.(?:ts|tsx|mts)$/u.test(file)) {
    return `${text}\n${file.endsWith(".md") ? "One more line." : "// backtest"}\n`;
  }
  if (name === undefined) {
    // From the last to the first, so each edit leaves the earlier positions where they were.
    return topLevelNames(file, text)
      .toReversed()
      .reduce((edited, each) => editedOne(file, each, edited), text);
  }
  return editedOne(file, name, text);
}

function editedOne(file: string, name: string, text: string) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement) && name === "default") {
      const from = statement.expression.getStart(source);
      const to = statement.expression.end;
      return `${text.slice(0, from)}(void 0, ${text.slice(from, to)})${text.slice(to)}`;
    }
    if (
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === name &&
      statement.body !== undefined
    ) {
      const at = statement.body.getStart(source) + 1;
      return `${text.slice(0, at)} void 0;${text.slice(at)}`;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (
          declaration.name.getText(source) === name &&
          declaration.initializer !== undefined
        ) {
          const from = declaration.initializer.getStart(source);
          const to = declaration.initializer.end;
          return `${text.slice(0, from)}(void 0, ${text.slice(from, to)})${text.slice(to)}`;
        }
      }
    }
    if (
      (ts.isClassDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement)) &&
      statement.name?.text === name
    ) {
      const at = text.indexOf("{", statement.name.end) + 1;
      const member = ts.isClassDeclaration(statement)
        ? " static backtest = 0;"
        : " backtest?: 0;";
      return `${text.slice(0, at)}${member}${text.slice(at)}`;
    }
  }
  return `${text}\n// backtest\n`;
}

const releases = new Map<string, Promise<Plan>>();

/** A release's own change, planned on this tree's tracer, once per range. */
function releasePlan(range: { base: string; head: string }, held: Tracer) {
  const key = `${range.base}..${range.head}`;
  const known = releases.get(key);
  if (known !== undefined) {
    return known;
  }
  const made = selectAffected({
    root,
    base: range.base,
    head: range.head,
    changes: changesFromGit({ repo: root, ...range }),
    laneMap,
    harness,
    lanes,
    tracer: held,
    related: () => Promise.resolve([]),
  }).then((plan) => {
    const missing = plan.changed.declarations.filter(
      (unit) =>
        unit.change !== "removed" &&
        !/\.test\.tsx?$/u.test(unit.file) &&
        !held.units(unit.file).some((candidate) => candidate.key === unit.key)
    );
    return missing.length === 0 ? plan : { ...plan, wide: true };
  });
  releases.set(key, made);
  return made;
}

export async function select(change: {
  files: string[];
  declarations: { file: string; name: string }[];
  range?: { base: string; head: string };
}) {
  tracer ??= createTracer(root, harness.files);
  const plans: Plan[] = [];
  if (change.range !== undefined) {
    plans.push(await releasePlan(change.range, tracer));
  }
  for (const file of change.range === undefined ? change.files : []) {
    const before = readFileSync(join(root, file), "utf8");
    const after = editedInside(
      file,
      change.declarations.find((item) => item.file === file)?.name,
      before
    );
    // oxlint-disable-next-line eslint/no-await-in-loop -- One plan at a time on the one tracer.
    const plan = await selectAffected({
      root,
      base: "HEAD",
      head: "HEAD",
      changes: [
        {
          path: file,
          status: "modified",
          before: () => before,
          after: () => after,
        },
      ],
      laneMap,
      harness,
      lanes,
      tracer,
      related: () => Promise.resolve([]),
    });
    plans.push(plan);
  }
  const picked = new Map<string, string[]>();
  for (const plan of plans) {
    for (const lane of plan.release.lanes) {
      picked.set(lane.lane, [
        ...(picked.get(lane.lane) ?? []),
        ...lane.reasons.map(
          (reason) =>
            `${reason.from} -> ${reason.chain.join(" > ")} -> ${reason.surface}`
        ),
      ]);
    }
    for (const lane of plan.release.smoke) {
      picked.set(lane, [
        ...(picked.get(lane) ?? []),
        "a smoke lane, run by every targeted gate",
      ]);
    }
  }
  return {
    wide: plans.some((plan) => plan.wide),
    lanes: [...picked].map(([lane, reasons]) => ({ lane, reasons })),
  };
}
