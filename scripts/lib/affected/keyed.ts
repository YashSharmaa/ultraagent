/**
 * Tables read by a string key, traced per key (AFG50). A tool's row in `config/tools.ts` is read as
 * `tools[name]`, and a feature switch as `featureOn(market, "voiceReplies")` or
 * `authorize({ features: ["voiceReplies"] })`: find-references cannot see a call by string, so a
 * changed row was reached only through its whole table, a hub, which made the change wide. For the
 * tables named here, a changed key (its row, or anything inside it) reaches the code that names that
 * key: a string literal of exactly that key, a property read of that name (`features.voiceReplies`),
 * and, for a tool, the tool's own file (`agent/tools/<name>.ts`, `agent/subagents/<name>/`), which
 * eve names the tool by. A key that nothing names is reached through its whole table, every reader
 * of it, which a row's own references could miss where the table is read through a widened type
 * (`const rows: Record<string, Row> = tools`). A table that is not on this list keeps today's
 * behaviour.
 *
 * What a generic reader of the table does for that key (the control plane's gate reading the row of
 * the tool a turn calls) runs only where that key is used, which is where it is named; that is the
 * proof the narrowing rests on, held by the tests in `tests/tooling/affected.test.ts` and probed on
 * the tree (AFG50).
 */
import ts from "typescript";

export interface KeyedTable {
  /** The file and the top-level object whose own keys are read by string. */
  readonly file: string;
  readonly container: string;
  /** How its keys are read. */
  readonly readAs: string;
  /** Whether a key is also a tool, named by its own file (`agent/tools/<key>.ts`). */
  readonly toolFiles: boolean;
}

/** Every table traced per key. A table not here is reached whole, as before. */
export const keyedTables: readonly KeyedTable[] = [
  {
    file: "config/tools.ts",
    container: "tools",
    readAs:
      "tools[name] by the tool a turn calls, and the tool's name in lists",
    toolFiles: true,
  },
  ...[
    "launchFeatures",
    "crmConnectorFeatures",
    "workConnectorFeatures",
    "speakUpFeatures",
  ].map((container) => ({
    file: "config/features.ts",
    container,
    readAs:
      'featureOn(market, "<name>"), authorize({ features: ["<name>"] }) and features.<name>',
    toolFiles: false,
  })),
  {
    // GTM42: a counter's own label lists, by the metric name its points are recorded under.
    file: "core/telemetry/counters.ts",
    container: "pointClosures",
    readAs:
      'ownEntry(pointClosures, name) and Object.hasOwn(pointClosures, name) by the name a point is recorded under (traceMetric("<name>", ...)), and Object.values for the operator API\'s lists',
    toolFiles: false,
  },
];

/**
 * The settings file's exported objects, read as `<object>.<key>` (GTM11). Each is a table of its own
 * and is traced per key, but not by the key's name alone, as the tables above are: a setting's keys
 * are short words (`on`, `ms`, `limit`) that every other object has too. A changed key reaches the
 * code its own references find through the type checker (`oneReply.channelChars`, under any import
 * name), and, as the fallback AFG50 makes for a key nothing names, every use of its object that is
 * not a read of another key by a static name: the code that passes, spreads, destructures, iterates
 * it or reads it by a computed key (`trace.ts`, `containerUses`). A key that nothing reads at all
 * is reached through its object's uses as any member is (`unreferenced`).
 */
const keyedSettings = {
  file: "config/settings.ts",
  readAs:
    "<object>.<key> through the type checker, and the object's whole uses",
} as const;

/** Whether a unit is a key of one of the settings file's objects, at any depth: `oneReply.channelChars`. */
export function settingKey(path: string, key: string) {
  return path === keyedSettings.file && /^[A-Za-z_$][\w$]*\.[^/]+$/u.test(key);
}

/**
 * Closed lists of string literals whose entries are used as literals (GTM12): a changed entry
 * changes what the list's readers answer only for that exact string, and a string reaches them only
 * where code writes it, so an entry added or removed reaches where that literal is written, and the
 * list's own tests. A list is named here only when something proves its inputs are literals in our
 * code: for `failurePlaces`, its test reads every `logFailure` place and fails on one that is not a
 * quoted entry, and a place built at run time is `other` by design. A list read by order, by index,
 * or against outside input (a MIME type from an upload, a word from a person) stays a whole
 * declaration, traced through every reader. A change outside the entries (the type, a wrapper, the
 * order alone) is the declaration's own and is traced whole too.
 */
export interface ClosedList {
  readonly file: string;
  readonly container: string;
  readonly readAs: string;
  /** The list's own tests, run with any change to an entry. */
  readonly tests: readonly string[];
  /** Calls whose first argument may build an entry at run time from a template (GTM20). */
  readonly builtIn: readonly string[];
  /**
   * The list's readers proved to answer for one name at a time (GTM42), `file#unit`. Every other
   * reference to the list reads it whole (a served list, a union over every name, a check against
   * outside input) and is reached by any entry's change. Undefined: every reader answers per name,
   * as `failurePlaces`'s test proves.
   */
  readonly perName?: readonly string[];
}

export const closedLists: readonly ClosedList[] = [
  {
    file: "core/telemetry/failure-places.ts",
    container: "failurePlaces",
    readAs:
      'logFailure(error, "<place>"): failureCodeOf maps a listed place to its code, any other to "other"',
    tests: ["tests/telemetry/failure-places.test.ts"],
    builtIn: ["logFailure"],
  },
  {
    // GTM42. Its whole readers are reached: the workspace's reserved names (checked against a
    // person's own metric names), the operator API's served and unweighed lists, the union of
    // every metric's label codes (`writtenLabelValues`). The two below hold the names as the
    // closed list of one label, `type` on `telemetry.unknown_attribute` and
    // `telemetry.content_canary`, whose value is the name a dropped attribute was recorded on: a
    // name added changes what that label accepts for that name alone, and only where it is
    // recorded.
    file: "core/ports/telemetry.ts",
    container: "metricNames",
    readAs:
      'traceMetric("<name>", ...) and the port\'s other record calls, by the name written there',
    tests: [],
    builtIn: [],
    perName: [
      "core/telemetry/labels.ts#telemetryNames",
      "compose/observability.ts#closedListsFor/names",
    ],
  },
  {
    // GTM42. `CounterPointName` is the keys of `pointClosures`, a keyed table of its own; this list
    // is read whole by the operator API's served counter names, which is reached.
    file: "core/telemetry/counters.ts",
    container: "counterPointNames",
    readAs:
      "the operator API's served counter names, and the name a point is recorded under",
    tests: [],
    builtIn: [],
    perName: [],
  },
];

/**
 * Zod schemas whose parse takes only our own typed code for a part of them (GTM41), so a key of
 * that part, added, removed or changed, changes what the parse accepts only where the type check
 * holds it: the parse is not reached for that part, and its readers are, through the key.
 */
export interface TypedParse {
  readonly file: string;
  /** The top-level schema a parse is of, and the keys of it this holds for. */
  readonly schema: string;
  readonly keys: readonly string[];
  /**
   * Whole reads of that part that only compare two parses of this schema, to refuse a row's change
   * there: a key every parse fills alike compares alike, so they are not reached either.
   */
  readonly guards: readonly string[];
  readonly proof: string;
}

export const typedParses: readonly TypedParse[] = [
  {
    file: "core/control-plane/types.ts",
    schema: "controlPlaneSchema",
    keys: ["copy"],
    guards: [
      "core/control-plane/overrides.ts#wordingChanges",
      "core/control-plane/overrides.ts#wordingChanges/was",
    ],
    proof:
      "The control plane's wording comes from the file, `config/copy.ts` through `defineControlPlane`, whose input is `ControlPlaneInput` (z.input), so a key the file does not give fails the type check or takes its default; a database row is refused any change under `copy` (`wordingChanges` in core/control-plane/overrides.ts), parsed or not; no lane or package script sets CONTROL_PLANE_OVERRIDES.",
  },
];

/** A closed list's entries in one text of its file, and the declaration around them with the entries cut out. */
function listOf(list: ClosedList, text: string | undefined) {
  if (text === undefined) {
    return undefined;
  }
  const file = ts.createSourceFile(
    list.file,
    text,
    ts.ScriptTarget.Latest,
    true
  );
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) {
      continue;
    }
    for (const declaration of statement.declarationList.declarations) {
      if (
        !ts.isIdentifier(declaration.name) ||
        declaration.name.text !== list.container
      ) {
        continue;
      }
      let value = declaration.initializer;
      while (
        value !== undefined &&
        (ts.isAsExpression(value) ||
          ts.isSatisfiesExpression(value) ||
          ts.isParenthesizedExpression(value))
      ) {
        value = value.expression;
      }
      if (value === undefined || !ts.isArrayLiteralExpression(value)) {
        return undefined;
      }
      const entries: string[] = [];
      for (const element of value.elements) {
        if (
          !ts.isStringLiteral(element) &&
          !ts.isNoSubstitutionTemplateLiteral(element)
        ) {
          return undefined;
        }
        entries.push(element.text);
      }
      const around = `${text.slice(statement.getStart(file), value.getStart(file))}[]${text.slice(value.end, statement.end)}`;
      return { entries, around };
    }
  }
  return undefined;
}

/**
 * The entries a change to a closed list added or removed, or undefined where the change is not to
 * its entries alone: something around them changed, an entry is not a plain string, or the entries
 * differ only in order or repeats. Undefined is traced as the whole declaration.
 */
export function changedEntries(
  list: ClosedList,
  before: string | undefined,
  after: string | undefined
) {
  const was = listOf(list, before);
  const is = listOf(list, after);
  if (was === undefined || is === undefined || was.around !== is.around) {
    return undefined;
  }
  const old = new Set(was.entries);
  const now = new Set(is.entries);
  if (old.size !== was.entries.length || now.size !== is.entries.length) {
    return undefined;
  }
  const entries = [
    ...is.entries.filter((entry) => !old.has(entry)),
    ...was.entries.filter((entry) => !now.has(entry)),
  ];
  return entries.length === 0 ? undefined : entries;
}

/**
 * The table and key a unit is or sits in: `tools.web_search` and `tools.web_search.port` are both
 * `web_search`. A key with a dot in it (`pointClosures["records.sender_kinds"]`) is found by its
 * row's unit when `parentOf` names each unit's container (GTM42).
 */
export function keyedMember(
  path: string,
  key: string,
  parentOf?: (key: string) => string | undefined
) {
  for (const table of keyedTables) {
    if (table.file !== path || !key.startsWith(`${table.container}.`)) {
      continue;
    }
    const row =
      parentOf === undefined
        ? undefined
        : rowKey(key, table.container, parentOf);
    const name =
      row !== undefined
        ? row.slice(table.container.length + 1)
        : (key.slice(table.container.length + 1).split(".")[0] ?? "");
    if (name !== "") {
      return { table, name };
    }
  }
  return undefined;
}

/** The key of the row a unit is or sits in: the one whose container is the table itself. */
function rowKey(
  key: string,
  container: string,
  parentOf: (key: string) => string | undefined
) {
  let row: string | undefined = key;
  for (let depth = 0; depth < 64 && row !== undefined; depth += 1) {
    const up = parentOf(row);
    if (up === container) {
      return row;
    }
    row = up;
  }
  return undefined;
}

/**
 * Whether a string literal is an entry of a closed list or a row's own key (GTM42): another list's
 * entry for the same name, a sibling, not a place that writes it.
 */
export function siblingLiteral(node: ts.Node) {
  const parent = node.parent;
  if (ts.isPropertyAssignment(parent) && parent.name === node) {
    return true;
  }
  if (!ts.isArrayLiteralExpression(parent)) {
    return false;
  }
  let at: ts.Node = parent.parent;
  while (
    ts.isAsExpression(at) ||
    ts.isSatisfiesExpression(at) ||
    ts.isParenthesizedExpression(at)
  ) {
    at = at.parent;
  }
  return (
    ts.isVariableDeclaration(at) &&
    ts.isIdentifier(at.name) &&
    closedLists.some(
      (list) =>
        list.container === at.name.getText() &&
        list.file === at.getSourceFile().fileName.slice(-list.file.length)
    )
  );
}

/**
 * The positions in one file that name a key: a string literal of exactly the key, or a property read
 * of that name. A property assignment of that name (another table's row for the same key) is a
 * sibling, not a reader, and is not one.
 */
export function namingPositions(file: ts.SourceFile, name: string) {
  const found: number[] = [];
  if (!file.text.includes(name)) {
    return found;
  }
  const visit = (node: ts.Node) => {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      node.text === name &&
      !ts.isImportDeclaration(node.parent) &&
      !ts.isExportDeclaration(node.parent) &&
      !siblingLiteral(node)
    ) {
      found.push(node.getStart(file));
    } else if (ts.isPropertyAccessExpression(node) && node.name.text === name) {
      found.push(node.name.getStart(file));
    }
    node.forEachChild(visit);
  };
  visit(file);
  return found;
}

/** A tool's own files, which eve names it by. */
export function toolFileFor(path: string, name: string) {
  return (
    path === `agent/tools/${name}.ts` ||
    path === `agent/tools/${name}.tsx` ||
    path.startsWith(`agent/subagents/${name}/`)
  );
}

/** How code reads a whole table: its keys alone, or every row. */
type WholeRead = "keys" | "rows";

const objectReads = new Map<string, WholeRead>([
  ["keys", "keys"],
  ["getOwnPropertyNames", "keys"],
  ["values", "rows"],
  ["entries", "rows"],
]);

/** The name an expression ends in: `tools`, `plane.tools`, `plane?.tools!`, `(plane.tools)`. */
export function finalName(expression: ts.Expression): string | undefined {
  let at: ts.Expression = expression;
  while (
    ts.isParenthesizedExpression(at) ||
    ts.isNonNullExpression(at) ||
    ts.isAsExpression(at) ||
    ts.isSatisfiesExpression(at)
  ) {
    at = at.expression;
  }
  if (ts.isIdentifier(at)) {
    return at.text;
  }
  if (ts.isPropertyAccessExpression(at)) {
    return at.name.text;
  }
  return undefined;
}

/**
 * The places in one file that read a table whole (AFG54): `Object.keys(t)` reads its keys alone;
 * `Object.values(t)`, `Object.entries(t)`, `JSON.stringify(t)` and `for (k in t)` read every row.
 * Such a reader gathers over the keys (the tools a routine step may use, a hash of the names, a
 * check that the table changed), so a key's change reaches it though it names no key. `isTable` says
 * whether an operand is the table.
 */
export function wholeReads(
  file: ts.SourceFile,
  isTable: (operand: ts.Expression) => boolean
) {
  const found: { position: number; read: WholeRead }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const [operand] = node.arguments;
      if (
        operand !== undefined &&
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression)
      ) {
        const read =
          callee.expression.text === "Object"
            ? objectReads.get(callee.name.text)
            : callee.expression.text === "JSON" &&
                callee.name.text === "stringify"
              ? "rows"
              : undefined;
        if (read !== undefined && isTable(operand)) {
          found.push({ position: node.getStart(file), read });
        }
      }
    } else if (ts.isForInStatement(node) && isTable(node.expression)) {
      found.push({ position: node.getStart(file), read: "rows" });
    }
    node.forEachChild(visit);
  };
  visit(file);
  return found;
}
