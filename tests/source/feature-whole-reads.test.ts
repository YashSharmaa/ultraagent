/**
 * The targeted gate traces a feature switch per key (AFG50): a change to `voiceReplies` reaches the
 * code that names `voiceReplies`, not every reader of the feature tables. That holds only while no
 * product code gathers over every switch: a reader that does (a count of what is on, a hash of the
 * names, a list it hands on) is reached by every switch's change though it names none of them, and
 * the selector cannot see it by name or by type (the rows are booleans). The tools table's own such
 * readers are found by type and traced (AFG54). So every place that reads a feature table or a
 * market's `features` whole is named here with why it still reads one switch at a time; a new one
 * fails this test until it is added, with its reason, or the per-key trace is taken off the table
 * (`scripts/lib/affected/keyed.ts`).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  finalName,
  keyedTables,
  wholeReads,
} from "../../scripts/lib/affected/keyed";
import { parse, unitAt, unitsOf } from "../../scripts/lib/affected/units";
import { treeFiles } from "./tree-files";

/** Each whole read of the switches, and why the switch it acts on is still the one its caller names. */
const perKey = {
  // A Map of the market's switches, read with `get` by the name the tool's row gives (`feature:`),
  // which names the switch in config/tools.ts.
  "agent/lib/orchestration/start.ts#madeHere rows": "read by name",
  "agent/tools/tasks.ts#readCodeHere rows": "read by name",
  // Each switch a rule names must be a switch: names, never values.
  "core/control-plane/doctor.ts#ruleNameFindings keys": "names only",
  // At `internal`, every switch that is off is turned on (FD1), each by its own name, unless ctl
  // turned that name off; what each switch becomes is read by its own name downstream.
  "core/control-plane/overrides.ts#foundersGetEverything rows":
    "one switch at a time",
  // An adapter's own `handling.features` (what a vendor offers), not a market's switches.
  "core/control-plane/types.ts#dataHandlingSchema rows": "another table",
} as const;

const names = new Set([
  "features",
  ...keyedTables
    .filter((table) => !table.toolFiles)
    .map((table) => table.container),
]);

describe("feature switches are read one at a time (AFG50, AFG54)", () => {
  it("names every place that reads a feature table whole", () => {
    const found = new Set<string>();
    for (const path of treeFiles(
      "agent",
      "app",
      "adapters",
      "compose",
      "config",
      "core",
      "db",
      "shared"
    )) {
      if (!/\.tsx?$/u.test(path) || /(^|\/)_?tests\/|\.test\.tsx?$/u.test(path))
        continue;
      const text = readFileSync(path, "utf8");
      if (!/features/iu.test(text)) continue;
      const file = parse(path, text);
      for (const read of wholeReads(file, (operand) =>
        names.has(finalName(operand) ?? "")
      )) {
        found.add(
          `${path}#${unitAt(unitsOf(file), read.position)?.key ?? "module:load"} ${read.read}`
        );
      }
    }
    expect([...found].toSorted()).toStrictEqual(Object.keys(perKey).toSorted());
  });
});
