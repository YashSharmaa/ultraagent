/**
 * Callers upward, declaration by declaration, through the TypeScript language service: from a
 * changed unit to every unit that refers to it, until the surfaces. Find-references passes through
 * an interface or a port to the callers of that one member (an adapter's method is reached by the
 * tools that call the port's method, not by everything wired beside it), and an implementer's own
 * declaration of the member is not a caller, so it is skipped, and neither is a type's use, since
 * types are erased and nothing runs there. Edges are memoised; depth, the count
 * of units asked and the time are capped, and a cap hit makes the change wide (aff-select, AFG4).
 */
import { readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import ts from "typescript";
import type { KeyedTable } from "./keyed";
import {
  finalName,
  keyedMember,
  namingPositions,
  settingKey,
  siblingLiteral,
  toolFileFor,
  typedParses,
  wholeReads,
} from "./keyed";
import { definitionIds, idsReadBy, narrowedReaders } from "./narrowed";
import { placeUnit } from "./surfaces";
import type { Unit } from "./units";
import { isZodCall, nameOf, unitAt, unitsOf, zodNames } from "./units";

export interface TraceLimits {
  /** The longest chain of callers walked from one changed unit. */
  readonly depth: number;
  /** Units whose references are asked, over the whole run: the cost cap. */
  readonly units: number;
  /** Declarations one changed unit may reach before it counts as a hub. */
  readonly visit: number;
  /** The whole trace's time. */
  readonly ms: number;
  /** A changed unit reaching more than this share of every surface makes the change wide. */
  readonly share: number;
}

export interface Start {
  readonly file: string;
  readonly key: string;
  /** Why this unit is traced: the changed declaration, or the rule that named it. */
  readonly why: string;
  /** How the unit itself changed, for a changed unit: an object literal's added member also reaches its containers' whole uses (GTM11). */
  readonly change?: "added" | "changed";
}

interface Reached {
  readonly surface: string;
  /** From the changed unit to the surface's unit: `file#key` each. */
  readonly chain: readonly string[];
}

export interface StartResult {
  readonly start: Start;
  readonly surfaces: readonly Reached[];
  readonly lanes: readonly Reached[];
  readonly tests: readonly string[];
  readonly visited: number;
  readonly wide: string | undefined;
}

/**
 * A test vitest runs: the walk stops there. A helper or fixture beside the tests (`tests/helpers/`,
 * `core/x/tests/fixtures.ts`) is walked through like any other code, since a lane's harness imports
 * them too (AFG31).
 */
export const isSpecFile = (path: string) => /\.test\.tsx?$/u.test(path);

const declarationKinds = new Set([
  ts.SyntaxKind.PropertyAssignment,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.PropertyDeclaration,
  ts.SyntaxKind.PropertySignature,
  ts.SyntaxKind.MethodSignature,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
  ts.SyntaxKind.EnumMember,
]);

const memberKinds = new Set<string>([
  ts.ScriptElementKind.memberVariableElement,
  ts.ScriptElementKind.memberFunctionElement,
  ts.ScriptElementKind.memberGetAccessorElement,
  ts.ScriptElementKind.memberSetAccessorElement,
  ts.ScriptElementKind.enumMemberElement,
]);

/**
 * Whether a reference is a type's: an annotation, `typeof x`, an interface's `extends`. Types are
 * erased, so nothing runs there and the reach stops; a class's own `extends` is a value and runs.
 */
function inTypePosition(node: ts.Node) {
  let at = node;
  while (!ts.isSourceFile(at)) {
    if (ts.isExpressionWithTypeArguments(at)) {
      const clause = at.parent;
      return !(
        ts.isHeritageClause(clause) &&
        clause.token === ts.SyntaxKind.ExtendsKeyword &&
        (ts.isClassDeclaration(clause.parent) ||
          ts.isClassExpression(clause.parent))
      );
    }
    if (ts.isTypeNode(at)) {
      return true;
    }
    if (ts.isStatement(at) || ts.isBlock(at)) {
      return false;
    }
    at = at.parent;
  }
  return false;
}

const inTree = (path: string) =>
  !path.startsWith("..") && !path.includes("node_modules/");

/** The deepest node at a position. */
function nodeAt(file: ts.SourceFile, position: number) {
  let found: ts.Node = file;
  const visit = (node: ts.Node) => {
    if (position >= node.getStart(file) && position < node.end) {
      found = node;
      node.forEachChild(visit);
    }
  };
  file.forEachChild(visit);
  return found;
}

/**
 * Whether a reference to a container reads another of its members by a static name: `c.other`,
 * `x.c.other`, `c["other"]`. Anything else (`c.member`, `f(c)`, `{ ...c }`, `c[key]`) is kept.
 */
function readsAnother(node: ts.Node, parent: ts.Node, member: string) {
  const use =
    ts.isPropertyAccessExpression(parent) && parent.name === node
      ? parent
      : node;
  const holder = use === node ? parent : use.parent;
  if (ts.isPropertyAccessExpression(holder) && holder.expression === use) {
    return holder.name.text !== member;
  }
  if (
    ts.isElementAccessExpression(holder) &&
    holder.expression === use &&
    (ts.isStringLiteral(holder.argumentExpression) ||
      ts.isNoSubstitutionTemplateLiteral(holder.argumentExpression))
  ) {
    return holder.argumentExpression.text !== member;
  }
  return false;
}

/** A text matched as itself inside a regular expression. */
function escaped(part: string) {
  return part.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Whether a template handed straight to one of these calls has fixed parts that, in order, could
 * make exactly this text (GTM20).
 */
function builds(node: ts.Node, literal: string, calls: readonly string[]) {
  const call = node.parent;
  if (
    !ts.isTemplateExpression(node) ||
    !ts.isCallExpression(call) ||
    !call.arguments.some((argument) => argument === node) ||
    !calls.includes(call.expression.getText())
  ) {
    return false;
  }
  const parts = [
    node.head.text,
    ...node.templateSpans.map((span) => span.literal.text),
  ];
  if (parts.join("").length === 0) {
    return false;
  }
  return new RegExp(`^${parts.map(escaped).join("[\\s\\S]*")}$`, "u").test(
    literal
  );
}

/** What a value sits in once the wrappers that do not change it are passed: `(x as T)!`. */
function outer(expression: ts.Expression) {
  let top: ts.Node = expression;
  while (
    ts.isParenthesizedExpression(top.parent) ||
    ts.isAsExpression(top.parent) ||
    ts.isSatisfiesExpression(top.parent) ||
    ts.isNonNullExpression(top.parent) ||
    ts.isTypeAssertionExpression(top.parent) ||
    ts.isAwaitExpression(top.parent)
  ) {
    top = top.parent;
  }
  return { top, holder: top.parent };
}

/** A property's name as written, or undefined for a computed one. */
function staticName(name: ts.Node | undefined) {
  return name !== undefined &&
    (ts.isIdentifier(name) ||
      ts.isStringLiteral(name) ||
      ts.isNoSubstitutionTemplateLiteral(name) ||
      ts.isNumericLiteral(name))
    ? name.text
    : undefined;
}

/**
 * Whether a use of a value tests only that it is there, or which object it is: `x === undefined`,
 * `x !== other`, `x == null`, `!x`, `typeof x`, `if (x)`, `x ? a : b`. None of them reads a key of
 * it, so a key below a container used this way is not reached there.
 */
function presenceOnly(top: ts.Node, holder: ts.Node) {
  if (ts.isBinaryExpression(holder)) {
    const operator = holder.operatorToken.kind;
    const other = holder.left === top ? holder.right : holder.left;
    const nothing =
      other.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(other) && other.text === "undefined");
    return (
      operator === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      operator === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      ((operator === ts.SyntaxKind.EqualsEqualsToken ||
        operator === ts.SyntaxKind.ExclamationEqualsToken) &&
        nothing)
    );
  }
  return (
    (ts.isPrefixUnaryExpression(holder) &&
      holder.operator === ts.SyntaxKind.ExclamationToken) ||
    ts.isTypeOfExpression(holder) ||
    ((ts.isIfStatement(holder) || ts.isWhileStatement(holder)) &&
      holder.expression === top) ||
    (ts.isConditionalExpression(holder) && holder.condition === top)
  );
}

export type Tracer = ReturnType<typeof createTracer>;

/** An expression without the wrappers that do not change what it reads: `as`, `satisfies`, `!`, parens. */
function unwrapped(expression: ts.Expression | undefined) {
  let at = expression;
  while (
    at !== undefined &&
    (ts.isAsExpression(at) ||
      ts.isSatisfiesExpression(at) ||
      ts.isParenthesizedExpression(at) ||
      ts.isNonNullExpression(at))
  ) {
    at = at.expression;
  }
  return at;
}

/**
 * A program of the tree, behind a language service, and the walk over it. `harness` names, for a
 * file, the lanes whose own harness it is (a lane's script, the fakes and helpers it imports, the
 * child scripts it starts, the wrapper its package script runs): reaching any unit of it picks those
 * lanes (AFG31).
 */
export function createTracer(
  root: string,
  harness: ReadonlyMap<string, readonly string[]> = new Map()
) {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(root, "tsconfig.json"),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined }
  );
  if (config === undefined) {
    throw new Error(`No tsconfig.json at ${root}`);
  }
  const fileNames = config.fileNames;
  const snapshots = new Map<string, ts.IScriptSnapshot>();
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => fileNames,
    getScriptVersion: () => "0",
    getScriptSnapshot(name) {
      const known = snapshots.get(name);
      if (known !== undefined) {
        return known;
      }
      const text = ts.sys.readFile(name);
      if (text === undefined) {
        return undefined;
      }
      const made = ts.ScriptSnapshot.fromString(text);
      snapshots.set(name, made);
      return made;
    },
    getCurrentDirectory: () => root,
    getCompilationSettings: () => ({ ...config.options, incremental: false }),
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: (name) => ts.sys.fileExists(name),
    readFile: (name) => ts.sys.readFile(name),
    readDirectory: (...args) => ts.sys.readDirectory(...args),
    directoryExists: (name) => ts.sys.directoryExists(name),
    getDirectories: (name) => ts.sys.getDirectories(name),
  };
  const service = ts.createLanguageService(host, ts.createDocumentRegistry());
  const program = () => {
    const made = service.getProgram();
    if (made === undefined) {
      throw new Error("The language service made no program");
    }
    return made;
  };
  const rel = (name: string) => relative(root, name).split("\\").join("/");
  const abs = (path: string) => (isAbsolute(path) ? path : join(root, path));
  const paths = fileNames.map(rel);
  const unitCache = new Map<string, Unit[]>();
  const units = (path: string) => {
    const known = unitCache.get(path);
    if (known !== undefined) {
      return known;
    }
    const file = program().getSourceFile(abs(path));
    const made = file === undefined ? [] : unitsOf(file, false);
    unitCache.set(path, made);
    return made;
  };
  const unitText = (path: string, unit: Unit) => {
    const file = program().getSourceFile(abs(path));
    return file === undefined
      ? ""
      : unit.spans
          .map(([start, end]) => file.text.slice(start, end))
          .join("\n");
  };
  const textCache = new Map<string, string>();
  const text = (path: string) => {
    const known = textCache.get(path);
    if (known !== undefined) {
      return known;
    }
    const read = (() => {
      try {
        return readFileSync(abs(path), "utf8");
      } catch {
        return "";
      }
    })();
    textCache.set(path, read);
    return read;
  };

  /** Each unit's container in a file, by key. */
  const parentIn =
    (path: string) =>
    (key: string): string | undefined =>
      units(path).find((candidate) => candidate.key === key)?.parent;

  const edges = new Map<string, string[]>();
  const unreferenced = new Set<string>();
  let asked = 0;

  /**
   * A harness reading a table by id, narrowed to the entries it can read (AFG51): the table's own
   * callers lose the reader's units, and each entry the reader can return gains them. Undefined
   * where the reader's code does not prove it, and nothing is narrowed.
   */
  let narrowings:
    | Map<string, { readers: string[]; entries: Set<string> }>
    | undefined;
  function narrowed() {
    if (narrowings !== undefined) {
      return narrowings;
    }
    narrowings = new Map();
    for (const narrowing of narrowedReaders) {
      const reader = program().getSourceFile(abs(narrowing.reader));
      const home = program().getSourceFile(abs(narrowing.table.file));
      if (reader === undefined || home === undefined) {
        continue;
      }
      const ids = idsReadBy(reader, narrowing.table.key);
      const declaration = home.statements
        .filter(ts.isVariableStatement)
        .flatMap((statement) => statement.declarationList.declarations)
        .find(
          (one) =>
            ts.isIdentifier(one.name) && one.name.text === narrowing.table.key
        );
      let initializer = declaration?.initializer;
      while (
        initializer !== undefined &&
        (ts.isAsExpression(initializer) ||
          ts.isSatisfiesExpression(initializer) ||
          ts.isParenthesizedExpression(initializer))
      ) {
        initializer = initializer.expression;
      }
      if (
        ids === undefined ||
        declaration === undefined ||
        initializer === undefined ||
        !ts.isArrayLiteralExpression(initializer)
      ) {
        continue;
      }
      const entries = new Set<string>();
      let placed = true;
      for (const element of initializer.elements) {
        // An entry by name, a factory's call (`olaPartnerDefinition()`) or a spread of one.
        const inner = ts.isSpreadElement(element)
          ? element.expression
          : element;
        const named = ts.isCallExpression(inner) ? inner.expression : inner;
        if (!ts.isIdentifier(named)) {
          placed = false;
          break;
        }
        const [definition] =
          service.getDefinitionAtPosition(
            abs(narrowing.table.file),
            named.getStart(home)
          ) ?? [];
        const where = definition === undefined ? "" : rel(definition.fileName);
        const unit =
          definition === undefined
            ? undefined
            : unitAt(units(where), definition.textSpan.start);
        if (unit === undefined) {
          placed = false;
          break;
        }
        const own = definitionIds(text(where));
        // An entry whose id its file does not say is one the reader may read.
        if (own.length === 0 || own.some((id) => ids.includes(id))) {
          entries.add(`${where}#${unit.key}`);
        }
      }
      const readers = references(
        narrowing.table.file,
        declaration.name.getStart(home)
      ).units.filter((unit) => unit.startsWith(`${narrowing.reader}#`));
      if (placed && readers.length > 0) {
        narrowings.set(`${narrowing.table.file}#${narrowing.table.key}`, {
          readers,
          entries,
        });
      }
    }
    return narrowings;
  }

  const namedCache = new Map<string, string[]>();
  /**
   * The units that name a key of a table read by string (AFG50): a literal of the key or a read of
   * that property, anywhere in the program, and for a tool its own files. None means the key is
   * reached through its table, as before.
   */
  function keyedCallers(
    name: string,
    toolFiles: boolean,
    self: { path: string; container: string }
  ) {
    const cacheKey = `${toolFiles ? "tool" : "key"}:${name}`;
    const known = namedCache.get(cacheKey);
    if (known !== undefined) {
      return known;
    }
    const out = new Set<string>();
    for (const path of paths) {
      if (toolFiles && toolFileFor(path, name)) {
        out.add(`${path}#module:load`);
      }
      if (!text(path).includes(name)) {
        continue;
      }
      const file = program().getSourceFile(abs(path));
      if (file === undefined) {
        continue;
      }
      for (const position of namingPositions(file, name)) {
        const unit = unitAt(units(path), position);
        const unitKey = unit?.key ?? "module:load";
        // The table's own rows name each other; a row is reached through its own key, not this one.
        if (
          path === self.path &&
          (unitKey === self.container ||
            unitKey.startsWith(`${self.container}.`))
        ) {
          continue;
        }
        out.add(`${path}#${unitKey}`);
      }
    }
    const list = [...out];
    namedCache.set(cacheKey, list);
    return list;
  }

  const wholeCache = new Map<string, { keys: string[]; rows: string[] }>();
  /**
   * The units that read a keyed table whole (AFG54): `Object.keys` of it reads its keys, and
   * `Object.values`, `Object.entries`, `JSON.stringify` and `for...in` read every row. A row's change
   * reaches the row readers, and a row added, removed or replaced reaches the key readers too, though
   * none of them names the key: the tools a routine step may use (`readTools`), a hash of the names.
   * An operand is the table when it resolves to the table's own declaration, or, where the table's
   * rows are objects, when its type is a string-keyed record whose rows carry every field the
   * table's rows all have (the control plane's `tools`, read as `plane.tools`). Only operands named
   * like the table, directly or one local name away, are put to the checker.
   */
  function wholeReaders(table: KeyedTable) {
    const cacheKey = `${table.file}#${table.container}`;
    const known = wholeCache.get(cacheKey);
    if (known !== undefined) {
      return known;
    }
    const found = { keys: new Set<string>(), rows: new Set<string>() };
    const checker = program().getTypeChecker();
    const home = program().getSourceFile(abs(table.file));
    const declaration = home?.statements
      .filter(ts.isVariableStatement)
      .flatMap((statement) => statement.declarationList.declarations)
      .find(
        (one) => ts.isIdentifier(one.name) && one.name.text === table.container
      );
    const own =
      declaration === undefined
        ? undefined
        : checker.getSymbolAtLocation(declaration.name);
    // The fields every row of the table spells out, when its rows are objects.
    let common: Set<string> | undefined;
    const initializer = unwrapped(declaration?.initializer);
    if (
      initializer !== undefined &&
      ts.isObjectLiteralExpression(initializer)
    ) {
      for (const property of initializer.properties) {
        if (!ts.isPropertyAssignment(property)) {
          continue;
        }
        const row = unwrapped(property.initializer);
        if (row === undefined || !ts.isObjectLiteralExpression(row)) {
          continue;
        }
        const fields = new Set(
          row.properties.flatMap((field) =>
            field.name !== undefined &&
            (ts.isIdentifier(field.name) || ts.isStringLiteral(field.name))
              ? [field.name.text]
              : []
          )
        );
        common =
          common === undefined
            ? fields
            : new Set([...common].filter((field) => fields.has(field)));
      }
    }
    const rowFields = [...(common ?? [])];
    const resolved = (symbol: ts.Symbol | undefined) =>
      symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0
        ? checker.getAliasedSymbol(symbol)
        : symbol;
    const isTable = (operand: ts.Expression) => {
      const at = unwrapped(operand);
      if (at === undefined) {
        return false;
      }
      const declared = ts.isIdentifier(at)
        ? checker.getSymbolAtLocation(at)?.valueDeclaration
        : undefined;
      const hop =
        declared !== undefined &&
        ts.isVariableDeclaration(declared) &&
        declared.initializer !== undefined
          ? finalName(declared.initializer)
          : undefined;
      if (finalName(at) !== table.container && hop !== table.container) {
        return false;
      }
      const target = ts.isPropertyAccessExpression(at) ? at.name : at;
      if (
        own !== undefined &&
        resolved(checker.getSymbolAtLocation(target)) === own
      ) {
        return true;
      }
      if (rowFields.length === 0) {
        return false;
      }
      const row = checker
        .getNonNullableType(checker.getTypeAtLocation(at))
        .getStringIndexType();
      return (
        row !== undefined &&
        rowFields.every((field) => row.getProperty(field) !== undefined)
      );
    };
    if (declaration !== undefined) {
      for (const path of paths) {
        if (!text(path).includes(table.container)) {
          continue;
        }
        const file = program().getSourceFile(abs(path));
        if (file === undefined) {
          continue;
        }
        for (const read of wholeReads(file, isTable)) {
          const unitKey =
            unitAt(units(path), read.position)?.key ?? "module:load";
          found[read.read].add(`${path}#${unitKey}`);
        }
      }
    }
    const lists = { keys: [...found.keys], rows: [...found.rows] };
    wholeCache.set(cacheKey, lists);
    return lists;
  }

  /** Every unit that refers to this one, by `file#key`. */
  function callers(path: string, key: string): string[] {
    const id = `${path}#${key}`;
    const known = edges.get(id);
    if (known !== undefined) {
      return known;
    }
    asked += 1;
    const keyed = keyedMember(path, key, parentIn(path));
    if (keyed !== undefined) {
      const named = keyedCallers(keyed.name, keyed.table.toolFiles, {
        path,
        container: keyed.table.container,
      });
      // A key nothing names is reached through its whole table: every reader of it (AFG50). A key
      // that is named still reaches the code that reads the table whole (AFG54): its rows' readers
      // always, its keys' readers when the row itself is added, removed or replaced.
      const whole = wholeReaders(keyed.table);
      const rowLevel = key === `${keyed.table.container}.${keyed.name}`;
      const list =
        named.length > 0
          ? [
              ...new Set([
                ...named,
                ...whole.rows,
                ...(rowLevel ? whole.keys : []),
              ]),
            ]
          : [`${path}#${keyed.table.container}`];
      edges.set(id, list);
      return list;
    }
    const unit = units(path).find((candidate) => candidate.key === key);
    const out = new Set<string>();
    const loadOnly = key === "module:load";
    if (unit !== undefined || loadOnly) {
      if (loadOnly || unit?.kind === "module" || unit?.names.length === 0) {
        // A statement run at load: whatever loads the file runs it.
        for (const other of units(path)) {
          if (other.kind === "declaration" && other.key !== key) {
            out.add(`${path}#${other.key}`);
          }
        }
        for (const importer of sideEffectImporters(path)) {
          out.add(`${importer}#module:load`);
        }
      }
      for (const position of unit?.names ?? []) {
        for (const reference of references(path, position).units) {
          if (reference !== id) {
            out.add(reference);
          }
        }
      }
      if (out.size === 0 && unit?.parent !== undefined) {
        // Nothing names it through any type: spread, iterated, called by a library, or dead. It is
        // reached as its container is, except where the container is read for another member.
        unreferenced.add(id);
        const container = units(path).find(
          (candidate) => candidate.key === unit.parent
        );
        const member = key.split(/[./]/u).at(-1) ?? key;
        for (const position of container?.names ?? []) {
          for (const reference of references(path, position, member).units) {
            out.add(reference);
          }
        }
        if (container?.names.length === 0) {
          out.add(`${path}#${container.key}`);
        }
      }
    }
    // A table a harness reads by id loses that reader; the entries it can read gain it (AFG51).
    const table = narrowed().get(id);
    for (const [, narrowing] of narrowed()) {
      if (narrowing.entries.has(id)) {
        for (const reader of narrowing.readers) {
          out.add(reader);
        }
      }
    }
    const list = [...out].filter(
      (caller) => table === undefined || !table.readers.includes(caller)
    );
    edges.set(id, list);
    return list;
  }

  /**
   * The units that refer to the name at a position. With `onlyMember`, a read of the container for
   * another of its members (`queries.other`) is not one. With `wholeOnly` too, the container may
   * itself be a member read as `x.container`, and a literal key (`container["other"]`) is a read of
   * that other member as well (GTM11): what is left is the read of `onlyMember` and every use of the
   * container as a whole (passed, spread, destructured, iterated, read by a computed key).
   */
  function references(
    path: string,
    position: number,
    onlyMember?: string,
    wholeOnly = false
  ) {
    const found = service.findReferences(abs(path), position) ?? [];
    const out: string[] = [];
    const sites: { unit: string; path: string; node: ts.Node }[] = [];
    const home = program().getSourceFile(abs(path));
    // `const { unsent } = ...` names a local and the property it reads: only the local's uses.
    const bound =
      home !== undefined && ts.isBindingElement(nodeAt(home, position).parent);
    for (const symbol of found) {
      if (!inTree(rel(symbol.definition.fileName))) {
        // A member of a library's type (`Set.has`, `Array.map`): its callers are everyone's.
        continue;
      }
      if (bound && memberKinds.has(symbol.definition.kind)) {
        continue;
      }
      for (const entry of symbol.references) {
        if (entry.isDefinition === true) {
          continue;
        }
        const where = rel(entry.fileName);
        if (!inTree(where)) {
          continue;
        }
        const file = program().getSourceFile(entry.fileName);
        if (file === undefined) {
          continue;
        }
        const at = entry.textSpan.start;
        const node = nodeAt(file, at);
        const parent = ts.isSourceFile(node) ? undefined : node.parent;
        if (
          parent !== undefined &&
          declarationKinds.has(parent.kind) &&
          nameOf(parent) === node
        ) {
          // Another implementer's own member: a sibling, not a caller.
          continue;
        }
        if (inTypePosition(node)) {
          continue;
        }
        if (
          onlyMember !== undefined &&
          parent !== undefined &&
          ts.isPropertyAccessExpression(parent) &&
          parent.expression === node &&
          parent.name.text !== onlyMember
        ) {
          continue;
        }
        if (
          wholeOnly &&
          onlyMember !== undefined &&
          parent !== undefined &&
          readsAnother(node, parent, onlyMember)
        ) {
          continue;
        }
        if (
          parent !== undefined &&
          ts.isShorthandPropertyAssignment(parent) &&
          memberKinds.has(symbol.definition.kind)
        ) {
          // `{ countDecisions }` met as the member it fills: an implementer, not a caller.
          continue;
        }
        const target = unitAt(units(where), at);
        if (target !== undefined) {
          out.push(`${where}#${target.key}`);
          sites.push({ unit: `${where}#${target.key}`, path: where, node });
        }
      }
    }
    return { units: out, sites };
  }

  const importerCache = new Map<string, string[]>();
  let importersRead = false;
  /** Files that import this one for its effect alone: `import "./x"`. */
  function sideEffectImporters(path: string) {
    if (!importersRead) {
      importersRead = true;
      const options = program().getCompilerOptions();
      for (const file of paths) {
        const body = text(file);
        for (const imported of ts.preProcessFile(body, true, true)
          .importedFiles) {
          const before = body.slice(
            Math.max(0, imported.pos - 24),
            imported.pos
          );
          if (!/\bimport\s*["'`]$/u.test(before)) {
            continue;
          }
          const resolved = ts.resolveModuleName(
            imported.fileName,
            abs(file),
            options,
            ts.sys
          ).resolvedModule;
          if (
            resolved === undefined ||
            resolved.isExternalLibraryImport === true
          ) {
            continue;
          }
          const to = rel(resolved.resolvedFileName);
          importerCache.set(to, [...(importerCache.get(to) ?? []), file]);
        }
      }
    }
    return importerCache.get(path) ?? [];
  }

  /** Units holding a literal: a seed id, a data file's name. Inside an import, the binding's users. */
  function literalUnits(needle: string, skip: (path: string) => boolean) {
    const out = new Set<string>();
    for (const path of paths) {
      if (skip(path)) {
        continue;
      }
      const body = text(path);
      let at = body.indexOf(needle);
      while (at !== -1) {
        const file = program().getSourceFile(abs(path));
        if (file !== undefined) {
          const node = nodeAt(file, at);
          const imported = ts.findAncestor(node, ts.isImportDeclaration);
          if (imported?.importClause === undefined) {
            const unit = unitAt(units(path), at);
            out.add(`${path}#${unit?.key ?? "module:load"}`);
          } else {
            const clause = imported.importClause;
            const names: ts.Identifier[] = [];
            if (clause.name !== undefined) {
              names.push(clause.name);
            }
            const bindings = clause.namedBindings;
            if (bindings !== undefined) {
              if (ts.isNamespaceImport(bindings)) {
                names.push(bindings.name);
              } else {
                names.push(...bindings.elements.map((element) => element.name));
              }
            }
            for (const name of names) {
              for (const reference of references(path, name.getStart(file))
                .units) {
                out.add(reference);
              }
            }
          }
        }
        at = body.indexOf(needle, at + needle.length);
      }
    }
    return [...out];
  }

  /**
   * Whether a unit is a member of an object literal (a property, a shorthand, a method or an
   * accessor), and whether that literal, or one around it, is handed to a call: a composition
   * root's options object (`createComposition({ ... })`), which the factory reads as it likes.
   */
  function objectMember(path: string, key: string) {
    const unit = units(path).find((candidate) => candidate.key === key);
    const file = program().getSourceFile(abs(path));
    const [position] = unit?.names ?? [];
    if (
      unit?.kind !== "member" ||
      file === undefined ||
      position === undefined
    ) {
      return undefined;
    }
    const member = nodeAt(file, position).parent;
    if (
      !(
        ts.isPropertyAssignment(member) ||
        ts.isShorthandPropertyAssignment(member) ||
        ts.isMethodDeclaration(member) ||
        ts.isGetAccessorDeclaration(member) ||
        ts.isSetAccessorDeclaration(member)
      ) ||
      !ts.isObjectLiteralExpression(member.parent)
    ) {
      return undefined;
    }
    let handed = false;
    for (
      let at: ts.Node = member.parent;
      !ts.isSourceFile(at);
      at = at.parent
    ) {
      const call = at.parent;
      if (
        ts.isObjectLiteralExpression(at) &&
        (ts.isCallExpression(call) || ts.isNewExpression(call)) &&
        (call.arguments ?? []).some((argument) => argument === at) &&
        call.expression.getText(file) !== "Object.freeze" &&
        // A zod schema's shape is read by key, not built into something else (GTM40).
        !isZodCall(call, zodIn(file))
      ) {
        handed = true;
      }
    }
    return { handed };
  }

  const zodCache = new Map<string, ReadonlySet<string>>();
  /** The names a file binds from zod, once per file. */
  function zodIn(file: ts.SourceFile) {
    const known = zodCache.get(file.fileName);
    if (known !== undefined) {
      return known;
    }
    const made = zodNames(file);
    zodCache.set(file.fileName, made);
    return made;
  }

  /** The declaration a unit names first, and its file: what a container's value is made from. */
  function declarationOf(path: string, unit: Unit) {
    const file = program().getSourceFile(abs(path));
    const [position] = unit.names;
    if (file === undefined || position === undefined) {
      return undefined;
    }
    return { file, node: nodeAt(file, position).parent };
  }

  /**
   * Whether a unit's value is a zod schema: built by a zod call (`z.object({...})`), or of a type
   * that carries zod's own `_zod` (`base.superRefine(...)`, a schema imported from elsewhere).
   */
  function zodUnit(path: string, unit: Unit) {
    const found = declarationOf(path, unit);
    if (found === undefined) {
      return false;
    }
    const { node, file } = found;
    if (!ts.isVariableDeclaration(node) && !ts.isPropertyAssignment(node)) {
      return false;
    }
    const value = unwrapped(node.initializer);
    if (value !== undefined && isZodCall(value, zodIn(file))) {
      return true;
    }
    const type = program().getTypeChecker().getTypeAtLocation(node.name);
    return (
      type.getProperty("_zod") !== undefined ||
      type.getProperty("_def") !== undefined
    );
  }

  /**
   * The parameter of our own code an argument is bound to, through the call's resolved signature:
   * undefined for a library's function, a body-less signature (an interface's method, an
   * overload), a rest parameter, or an argument past the list.
   */
  function parameterFor(
    call: ts.CallExpression | ts.NewExpression,
    argument: ts.Node
  ) {
    const index = (call.arguments ?? []).findIndex((one) => one === argument);
    if (index < 0) {
      return undefined;
    }
    const declaration = program()
      .getTypeChecker()
      .getResolvedSignature(call)?.declaration;
    if (
      declaration === undefined ||
      ts.isJSDocSignature(declaration) ||
      !("body" in declaration) ||
      declaration.body === undefined ||
      !inTree(rel(declaration.getSourceFile().fileName))
    ) {
      return undefined;
    }
    const parameters = declaration.parameters.filter(
      (one) => !(ts.isIdentifier(one.name) && one.name.text === "this")
    );
    const parameter = parameters[index];
    return parameter === undefined || parameter.dotDotDotToken !== undefined
      ? undefined
      : parameter;
  }

  interface KeyWalk {
    readonly out: Set<string>;
    readonly seen: Set<string>;
    /** The typed parses met on the way up, whose guards are not reached. */
    readonly typed: Set<(typeof typedParses)[number]>;
  }

  /**
   * Where a key's value goes from one use of a container on its path (GTM40): `path` is what is left
   * between the value at this use and the key. A read down that path is a reader, and its unit is
   * kept; a read of any other key is not; a read by a computed key, or any use that cannot be
   * followed, keeps its unit, as every whole use did (GTM11). A use that only passes the value on
   * is followed to where the key is read: a local it is bound to (`const copy = plane.copy.tasks`,
   * `const { findTime } = agentProtocols`), the parameter of our own function it is handed to, or
   * the named object it is spread into.
   */
  function follow(
    site: {
      readonly unit: string;
      readonly path: string;
      readonly node: ts.Node;
    },
    path: readonly string[],
    walk: KeyWalk,
    depth: number,
    called = false
  ): void {
    const { node } = site;
    const named = node.parent;
    if (
      (ts.isVariableDeclaration(named) ||
        ts.isFunctionDeclaration(named) ||
        ts.isClassDeclaration(named)) &&
      named.name === node
    ) {
      // The object's own declaration, met through a mock of its type: not a use.
      return;
    }
    const keep = () => walk.out.add(site.unit);
    const first =
      ts.isPropertyAccessExpression(named) && named.name === node
        ? named
        : node;
    if (!ts.isExpression(first)) {
      keep();
      return;
    }
    let value: ts.Expression = first;
    let at = 0;
    if (called) {
      // A factory's call is the object it returns.
      const { top, holder } = outer(value);
      if (!ts.isCallExpression(holder) || holder.expression !== top) {
        keep();
        return;
      }
      value = holder;
    }
    for (;;) {
      if (at === path.length) {
        keep();
        return;
      }
      const { top, holder } = outer(value);
      if (ts.isPropertyAccessExpression(holder) && holder.expression === top) {
        if (holder.name.text !== path[at]) {
          return;
        }
        value = holder;
        at += 1;
        continue;
      }
      if (ts.isElementAccessExpression(holder) && holder.expression === top) {
        const index = holder.argumentExpression;
        // `o["key"]` names a key; `o[step]` is read by a computed one.
        const name = ts.isIdentifier(index) ? undefined : staticName(index);
        if (name === undefined) {
          keep();
          return;
        }
        if (name !== path[at]) {
          return;
        }
        value = holder;
        at += 1;
        continue;
      }
      break;
    }
    const rest = path.slice(at);
    const { top, holder } = outer(value);
    if (presenceOnly(top, holder)) {
      // A container tested for being there or compared by identity: no key below it is read.
      return;
    }
    if (depth > 8) {
      keep();
      return;
    }
    const file = node.getSourceFile();
    if (ts.isVariableDeclaration(holder) && holder.initializer === top) {
      if (ts.isIdentifier(holder.name)) {
        followName(site.path, holder.name.getStart(file), rest, walk, depth);
        return;
      }
      if (ts.isObjectBindingPattern(holder.name)) {
        followBindings(site, holder.name, rest, walk, depth);
        return;
      }
    }
    if (
      (ts.isCallExpression(holder) || ts.isNewExpression(holder)) &&
      holder.expression !== top
    ) {
      const parameter = parameterFor(holder, top);
      if (parameter !== undefined && ts.isIdentifier(parameter.name)) {
        const where = rel(parameter.getSourceFile().fileName);
        followName(where, parameter.name.getStart(), rest, walk, depth);
        return;
      }
      if (
        parameter !== undefined &&
        ts.isObjectBindingPattern(parameter.name)
      ) {
        const where = rel(parameter.getSourceFile().fileName);
        followBindings(
          { unit: site.unit, path: where, node: parameter.name },
          parameter.name,
          rest,
          walk,
          depth
        );
        return;
      }
    }
    // Spread into a named object (`const c = { ...x }`, `{ oneReply: { ...real.oneReply } }`), or
    // set as a member of an object whose members are units (`{ copy: plane.copy.tasks }`): the uses
    // of that object or member, down the same path.
    const carrier = ts.isSpreadAssignment(holder)
      ? ts.isObjectLiteralExpression(holder.parent)
        ? holder.parent.parent
        : undefined
      : (ts.isPropertyAssignment(holder) && holder.initializer === top) ||
          (ts.isShorthandPropertyAssignment(holder) && holder.name === top)
        ? holder
        : undefined;
    if (
      carrier !== undefined &&
      (ts.isPropertyAssignment(carrier) ||
        ts.isShorthandPropertyAssignment(carrier) ||
        ts.isVariableDeclaration(carrier)) &&
      ts.isIdentifier(carrier.name)
    ) {
      const position = carrier.name.getStart(file);
      const unit = units(site.path).find((candidate) =>
        candidate.names.includes(position)
      );
      if (unit !== undefined) {
        uses(site.path, unit, rest, walk, depth + 1);
        return;
      }
    }
    // An object literal with no units of its own, handed on (`create({ contentScreen: c })`,
    // `f({ ...c })`): where the type it is handed to declares the member it now carries, that
    // member's readers, down the path (`deps.contentScreen.boundary[step]`).
    const literal =
      carrier !== undefined && ts.isObjectLiteralExpression(carrier.parent)
        ? carrier.parent
        : ts.isSpreadAssignment(holder) &&
            ts.isObjectLiteralExpression(holder.parent)
          ? holder.parent
          : undefined;
    const member = ts.isSpreadAssignment(holder)
      ? rest[0]
      : carrier !== undefined &&
          (ts.isPropertyAssignment(carrier) ||
            ts.isShorthandPropertyAssignment(carrier))
        ? staticName(carrier.name)
        : undefined;
    const below = ts.isSpreadAssignment(holder) ? rest.slice(1) : rest;
    if (
      literal !== undefined &&
      member !== undefined &&
      memberReaders(literal, member, below, walk, depth)
    ) {
      return;
    }
    keep();
  }

  /**
   * The readers of one member of an object literal, through the type it is handed to: each
   * declaration of that member on the literal's contextual type, followed down the path. False
   * where there is no such type, it does not declare the member, or a declaration is not ours.
   */
  function memberReaders(
    literal: ts.ObjectLiteralExpression,
    member: string,
    path: readonly string[],
    walk: KeyWalk,
    depth: number
  ) {
    const checker = program().getTypeChecker();
    const type = checker.getContextualType(literal);
    if (
      type === undefined ||
      (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0
    ) {
      return false;
    }
    const kinds = type.isUnion() ? type.types : [type];
    const declarations: ts.DeclarationName[] = [];
    for (const kind of kinds) {
      if ((kind.flags & ts.TypeFlags.Object) === 0) {
        continue;
      }
      const property = kind.getProperty(member);
      if (
        property === undefined ||
        kind.getStringIndexType() !== undefined ||
        (property.declarations ?? []).length === 0
      ) {
        return false;
      }
      for (const declaration of property.declarations ?? []) {
        const name = ts.getNameOfDeclaration(declaration);
        if (
          name === undefined ||
          !inTree(rel(declaration.getSourceFile().fileName))
        ) {
          return false;
        }
        declarations.push(name);
      }
    }
    if (declarations.length === 0) {
      return false;
    }
    for (const name of declarations) {
      followName(
        rel(name.getSourceFile().fileName),
        name.getStart(),
        path,
        walk,
        depth
      );
    }
    return true;
  }

  /** A destructure of a value on the key's path: the names bound on it are followed. */
  function followBindings(
    site: {
      readonly unit: string;
      readonly path: string;
      readonly node: ts.Node;
    },
    pattern: ts.ObjectBindingPattern,
    path: readonly string[],
    walk: KeyWalk,
    depth: number
  ) {
    for (const element of pattern.elements) {
      if (element.dotDotDotToken !== undefined) {
        if (ts.isIdentifier(element.name)) {
          followName(site.path, element.name.getStart(), path, walk, depth);
        } else {
          walk.out.add(site.unit);
        }
        continue;
      }
      const name = staticName(element.propertyName ?? element.name);
      if (name === undefined) {
        walk.out.add(site.unit);
        continue;
      }
      if (name !== path[0]) {
        continue;
      }
      if (ts.isIdentifier(element.name)) {
        followName(
          site.path,
          element.name.getStart(),
          path.slice(1),
          walk,
          depth
        );
      } else if (ts.isObjectBindingPattern(element.name)) {
        followBindings(site, element.name, path.slice(1), walk, depth);
      } else {
        walk.out.add(site.unit);
      }
    }
  }

  /** Every use of a local or parameter bound to a value on the key's path, followed down it. */
  function followName(
    path: string,
    position: number,
    rest: readonly string[],
    walk: KeyWalk,
    depth: number
  ) {
    const id = `${path}@${String(position)}:${rest.join(".")}`;
    if (walk.seen.has(id)) {
      return;
    }
    walk.seen.add(id);
    for (const site of references(path, position).sites) {
      follow(site, rest, walk, depth + 1);
    }
  }

  /**
   * The uses of one container on a key's path (GTM40), `path` being what is left down to the key:
   * each reference of its name, followed down the path, then its own container's with its own name
   * put in front of the path, up to the top-level value. A function's returned object is reached
   * through its calls. A zod schema at the top is not the data: where it is the shape of another
   * schema's key, that key's uses are followed, with the key's name in front; a schema made from it
   * (`const b = a.superRefine(...)`) is followed as itself; a parse of it keeps its unit, since the
   * key changes what the parse accepts, unless `typedParses` proves every input of that parse is
   * our own typed code for that part; any other use keeps its unit.
   */
  function uses(
    path: string,
    container: Unit,
    rest: readonly string[],
    walk: KeyWalk,
    depth: number
  ): void {
    const id = `${path}#${container.key}:${rest.join(".")}`;
    if (walk.seen.has(id) || depth > 12) {
      if (depth > 12) {
        walk.out.add(`${path}#${container.key}`);
      }
      return;
    }
    walk.seen.add(id);
    if (container.names.length === 0) {
      walk.out.add(`${path}#${container.key}`);
    }
    const above = container.parent;
    const inObject =
      container.kind === "member" &&
      above !== undefined &&
      container.key.startsWith(`${above}.`);
    const zod = !inObject && zodUnit(path, container);
    const found = declarationOf(path, container);
    const called =
      !inObject &&
      found !== undefined &&
      (ts.isFunctionDeclaration(found.node) ||
        (ts.isVariableDeclaration(found.node) &&
          found.node.initializer !== undefined &&
          (ts.isArrowFunction(
            unwrapped(found.node.initializer) ?? found.node
          ) ||
            ts.isFunctionExpression(
              unwrapped(found.node.initializer) ?? found.node
            ))));
    for (const position of container.names) {
      for (const site of references(path, position).sites) {
        if (zod) {
          schemaUse(path, container, site, rest, walk, depth);
        } else {
          follow(site, rest, walk, depth, called);
        }
      }
    }
    if (inObject) {
      const parent = units(path).find((candidate) => candidate.key === above);
      if (parent !== undefined) {
        uses(
          path,
          parent,
          [container.key.slice(above.length + 1), ...rest],
          walk,
          depth + 1
        );
      }
    }
  }

  const parses = new Set([
    "parse",
    "safeParse",
    "parseAsync",
    "safeParseAsync",
    "spa",
    "decode",
    "safeDecode",
    "decodeAsync",
    "safeDecodeAsync",
  ]);

  /** One use of a zod schema at the top of a key's path: see `uses`. */
  function schemaUse(
    path: string,
    schema: Unit,
    site: {
      readonly unit: string;
      readonly path: string;
      readonly node: ts.Node;
    },
    rest: readonly string[],
    walk: KeyWalk,
    depth: number
  ) {
    // Up the chain the schema starts: `schema.prefault({})`, `z.array(schema)`, `schema.parse(x)`.
    let chain: ts.Node = site.node;
    let rooted = true;
    let parsed = false;
    for (;;) {
      const parent = chain.parent;
      if (
        ts.isPropertyAccessExpression(parent) &&
        parent.expression === chain
      ) {
        if (
          parses.has(parent.name.text) &&
          ts.isCallExpression(parent.parent)
        ) {
          parsed = true;
          break;
        }
        chain = parent;
        continue;
      }
      if (ts.isCallExpression(parent) && parent.expression === chain) {
        chain = parent;
        continue;
      }
      if (
        ts.isCallExpression(parent) &&
        parent.arguments.some((argument) => argument === chain) &&
        isZodCall(parent, zodIn(parent.getSourceFile()))
      ) {
        // `z.strictObject(schema.shape)` keeps the same keys; inside a record, an array or a union
        // the data is read by index or by kind, so any read of it is one.
        const method = ts.isPropertyAccessExpression(parent.expression)
          ? parent.expression.name.text
          : "";
        const sameKeys =
          ts.isPropertyAccessExpression(chain) &&
          chain.name.text === "shape" &&
          ["object", "strictObject", "looseObject", "extend"].includes(method);
        rooted = rooted && sameKeys;
        chain = parent;
        continue;
      }
      if (
        ts.isParenthesizedExpression(parent) ||
        ts.isAsExpression(parent) ||
        ts.isSatisfiesExpression(parent) ||
        ts.isArrayLiteralExpression(parent)
      ) {
        if (ts.isArrayLiteralExpression(parent)) {
          rooted = false;
        }
        chain = parent;
        continue;
      }
      break;
    }
    if (parsed) {
      const typed = typedParses.find(
        (one) =>
          one.file === path &&
          one.schema === schema.key &&
          one.keys.includes(rest[0] ?? "")
      );
      if (typed === undefined) {
        walk.out.add(site.unit);
      } else {
        walk.typed.add(typed);
      }
      return;
    }
    const holder = chain.parent;
    if (
      (ts.isPropertyAssignment(holder) || ts.isVariableDeclaration(holder)) &&
      holder.initializer === chain &&
      ts.isIdentifier(holder.name)
    ) {
      const position = holder.name.getStart();
      const unit = units(site.path).find((candidate) =>
        candidate.names.includes(position)
      );
      if (unit !== undefined && unit.key !== schema.key) {
        uses(site.path, unit, rooted ? rest : [], walk, depth + 1);
        return;
      }
    }
    walk.out.add(site.unit);
  }

  /**
   * What else a start reaches because its containers are used (GTM11, GTM40): the uses of each
   * container up its path, followed down to this key (`uses`).
   */
  function containerUses(path: string, key: string) {
    const unit = units(path).find((candidate) => candidate.key === key);
    const walk: KeyWalk = { out: new Set(), seen: new Set(), typed: new Set() };
    const above = unit?.parent;
    if (
      unit?.kind === "member" &&
      above !== undefined &&
      key.startsWith(`${above}.`)
    ) {
      const parent = units(path).find((candidate) => candidate.key === above);
      if (parent !== undefined) {
        uses(path, parent, [key.slice(above.length + 1)], walk, 0);
      }
    }
    walk.out.delete(`${path}#${key}`);
    for (const typed of walk.typed) {
      for (const guard of typed.guards) {
        walk.out.delete(guard);
      }
    }
    return [...walk.out];
  }

  /** Whether a member unit is a key of a zod schema's shape (GTM40). */
  function zodKey(path: string, key: string) {
    const unit = units(path).find((candidate) => candidate.key === key);
    if (unit?.kind !== "member") {
      return false;
    }
    const found = declarationOf(path, unit);
    if (
      found === undefined ||
      !ts.isObjectLiteralExpression(found.node.parent)
    ) {
      return false;
    }
    const call = found.node.parent.parent;
    return isZodCall(call, zodIn(found.file));
  }

  /**
   * The extra callers a start has at its own level: none, or its containers' whole uses (GTM11). A
   * keyed table's row keeps its own model (AFG50, AFG54): a field added inside a row is the row's
   * shape changed, so it also reaches the code that reads the table's keys, as the row's own change
   * did when the separator still went with the row.
   */
  function startExtra(start: Start) {
    const keyed = keyedMember(start.file, start.key, parentIn(start.file));
    if (keyed !== undefined) {
      return start.change === "added" ? wholeReaders(keyed.table).keys : [];
    }
    const literal =
      start.change === "added"
        ? objectMember(start.file, start.key)
        : undefined;
    // A member added to an object a factory is handed reaches whatever the factory builds: the
    // top-level declaration, whole, as when the separator went with it.
    const top = start.key.split(/[./]/u)[0] ?? start.key;
    const handed = literal?.handed === true ? [`${start.file}#${top}`] : [];
    // A zod schema's key, added or changed, is reached through its readers and its containers'
    // uses followed down to it (GTM40); a changed one too, since a computed read meets either.
    return literal !== undefined ||
      settingKey(start.file, start.key) ||
      zodKey(start.file, start.key)
      ? [...containerUses(start.file, start.key), ...handed]
      : [];
  }

  /**
   * The units holding a string literal of exactly this text, outside one file (GTM12): where an
   * entry of a closed list is used. A test holding it is one of them. So is a template handed to
   * one of `calls` whose fixed parts fit the entry, which may build it at run time:
   * `logFailure(\`intro ${what}\`, cause)` builds "intro reaction" (GTM20). A template with no fixed
   * text at all is a value passed on, met where that value is written.
   */
  function literalSites(
    literal: string,
    outside: string,
    calls: readonly string[] = []
  ) {
    const out = new Set<string>();
    for (const path of paths) {
      if (
        path === outside ||
        !(
          text(path).includes(literal) ||
          calls.some((call) => text(path).includes(`${call}(\``))
        )
      ) {
        continue;
      }
      const file = program().getSourceFile(abs(path));
      if (file === undefined) {
        continue;
      }
      const visit = (node: ts.Node) => {
        if (
          ((ts.isStringLiteral(node) ||
            ts.isNoSubstitutionTemplateLiteral(node)) &&
            node.text === literal &&
            !siblingLiteral(node)) ||
          builds(node, literal, calls)
        ) {
          const unit = unitAt(units(path), node.getStart(file));
          out.add(`${path}#${unit?.key ?? "module:load"}`);
        }
        node.forEachChild(visit);
      };
      visit(file);
    }
    return [...out];
  }

  /**
   * The units that use a list's own declaration (GTM42): what reads it whole, by any name, through
   * the type checker. Its own file's type uses are erased and are not among them.
   */
  function listReaders(path: string, key: string) {
    const unit = units(path).find((candidate) => candidate.key === key);
    const out = new Set<string>();
    for (const position of unit?.names ?? []) {
      for (const reader of references(path, position).units) {
        if (reader !== `${path}#${key}`) {
          out.add(reader);
        }
      }
    }
    return [...out];
  }

  /**
   * The units outside a file that use a name it re-exports (GTM20): the references of its export
   * specifier, which the language service follows to every importer under any name.
   */
  function exportUsers(path: string, name: string) {
    const file = program().getSourceFile(abs(path));
    const out = new Set<string>();
    for (const statement of file?.statements ?? []) {
      if (
        !ts.isExportDeclaration(statement) ||
        statement.exportClause === undefined ||
        !ts.isNamedExports(statement.exportClause)
      ) {
        continue;
      }
      for (const element of statement.exportClause.elements) {
        if (element.name.text !== name) {
          continue;
        }
        for (const unit of references(path, element.name.getStart()).units) {
          if (!unit.startsWith(`${path}#`)) {
            out.add(unit);
          }
        }
      }
    }
    return [...out];
  }

  function trace(
    starts: readonly Start[],
    limits: TraceLimits,
    census: ReadonlySet<string>,
    stopAtWide: boolean
  ) {
    const total = census.size;
    const began = Date.now();
    // The lookup cap is per trace: a tracer kept for several plans starts each one afresh.
    const askedBefore = asked;
    const results: StartResult[] = [];
    let budget: string | undefined;
    /**
     * The walks finished whole in this trace, by their start (GTM13). A later walk that meets one of
     * those units takes its reach as it stands, the same set of units, surfaces, lanes and tests,
     * and does not walk it again; it counts every unit it takes toward its own visit cap, and a
     * depth past the cap through it counts as wide, as walking it would have.
     */
    const done = new Map<
      string,
      {
        readonly from: ReadonlyMap<string, string | undefined>;
        readonly depthOf: ReadonlyMap<string, number>;
        readonly surfaces: ReadonlyMap<string, Reached>;
        readonly lanes: ReadonlyMap<string, Reached>;
        readonly tests: ReadonlySet<string>;
        readonly deepest: number;
      }
    >();
    for (const start of starts) {
      if (stopAtWide && results.some((result) => result.wide !== undefined)) {
        // Wide already: the rest is not traced, and adds no reason of its own.
        results.push({
          start,
          surfaces: [],
          lanes: [],
          tests: [],
          visited: 0,
          wide: undefined,
        });
        continue;
      }
      if (budget !== undefined) {
        results.push({
          start,
          surfaces: [],
          lanes: [],
          tests: [],
          visited: 0,
          wide: budget,
        });
        continue;
      }
      const startId = `${start.file}#${start.key}`;
      const from = new Map<string, string | undefined>([[startId, undefined]]);
      const depthOf = new Map<string, number>([[startId, 0]]);
      const queue = [startId];
      // A start's own extra callers: a narrowed table's readers, its containers' whole uses.
      const extra = isSpecFile(start.file)
        ? []
        : [...(narrowed().get(startId)?.readers ?? []), ...startExtra(start)];
      let merged = 0;
      // The deepest level at which this walk met a unit with callers; -1 for none.
      let deepest = -1;
      const surfaces = new Map<string, Reached>();
      const lanes = new Map<string, Reached>();
      const tests = new Set<string>();
      let wide: string | undefined;
      const chainOf = (id: string) => {
        const chain: string[] = [];
        for (
          let at: string | undefined = id;
          at !== undefined;
          at = from.get(at)
        ) {
          chain.unshift(at);
        }
        return chain;
      };
      // The queue grows as it is walked: breadth first.
      for (const id of queue) {
        const hash = id.lastIndexOf("#");
        const path = id.slice(0, hash);
        const key = id.slice(hash + 1);
        if (isSpecFile(path)) {
          tests.add(path);
          continue;
        }
        const walked = id === startId ? undefined : done.get(id);
        if (walked !== undefined) {
          const at = depthOf.get(id) ?? 0;
          const head = chainOf(id);
          for (const [other, there] of walked.depthOf) {
            if (!from.has(other)) {
              from.set(other, walked.from.get(other));
              depthOf.set(other, at + there);
              merged += 1;
            }
          }
          for (const [name, hit] of walked.surfaces) {
            if (!surfaces.has(name)) {
              surfaces.set(name, {
                surface: name,
                chain: [...head, ...hit.chain.slice(1)],
              });
            }
          }
          for (const [name, hit] of walked.lanes) {
            if (!lanes.has(name)) {
              lanes.set(name, {
                surface: hit.surface,
                chain: [...head, ...hit.chain.slice(1)],
              });
            }
          }
          for (const test of walked.tests) {
            tests.add(test);
          }
          if (walked.deepest >= 0) {
            deepest = Math.max(deepest, at + walked.deepest);
          }
          if (walked.deepest >= 0 && at + walked.deepest >= limits.depth) {
            wide = `${start.file}#${start.key} has callers past depth ${String(limits.depth)}`;
            break;
          }
          if (queue.length + merged > limits.visit) {
            wide = `${start.file}#${start.key} reaches more than ${String(limits.visit)} declarations`;
            break;
          }
          continue;
        }
        const unit = units(path).find((candidate) => candidate.key === key);
        const placed = placeUnit(
          path,
          key,
          unit === undefined ? text(path) : unitText(path, unit)
        );
        if (placed.wide !== undefined) {
          wide = `${start.file}#${start.key} reaches ${placed.wide}`;
          break;
        }
        for (const surface of placed.surfaces) {
          if (!surfaces.has(surface)) {
            surfaces.set(surface, { surface, chain: chainOf(id) });
          }
        }
        for (const lane of [
          ...(placed.lane === undefined ? [] : [placed.lane]),
          ...(harness.get(path) ?? []),
        ]) {
          if (!lanes.has(lane)) {
            lanes.set(lane, { surface: `lane:${lane}`, chain: chainOf(id) });
          }
        }
        const depth = depthOf.get(id) ?? 0;
        if (Date.now() - began > limits.ms) {
          budget = `the trace ran past its time (${String(limits.ms)} ms)`;
          break;
        }
        if (asked - askedBefore >= limits.units) {
          budget = `the trace asked for the callers of ${String(asked - askedBefore)} units, its cap`;
          break;
        }
        if (queue.length + merged > limits.visit) {
          wide = `${start.file}#${start.key} reaches more than ${String(limits.visit)} declarations`;
          break;
        }
        // A change to a narrowed table itself changes what its reader finds: the reader is reached.
        const next =
          depth === 0 ? [...callers(path, key), ...extra] : callers(path, key);
        if (next.length > 0 && depth >= limits.depth) {
          wide = `${start.file}#${start.key} has callers past depth ${String(limits.depth)}`;
          break;
        }
        if (next.length > 0) {
          deepest = Math.max(deepest, depth);
        }
        for (const caller of next) {
          if (!from.has(caller)) {
            from.set(caller, id);
            depthOf.set(caller, depth + 1);
            queue.push(caller);
          }
        }
      }
      const concrete = [...surfaces.keys()].filter((surface) =>
        census.has(surface)
      );
      if (
        wide === undefined &&
        budget === undefined &&
        total > 0 &&
        concrete.length / total > limits.share
      ) {
        wide = `${start.file}#${start.key} reaches ${String(concrete.length)} of ${String(total)} surfaces, over ${String(Math.round(limits.share * 100))}%`;
      }
      if (wide === undefined && budget === undefined && extra.length === 0) {
        done.set(startId, { from, depthOf, surfaces, lanes, tests, deepest });
      }
      results.push({
        start,
        surfaces: [...surfaces.values()],
        lanes: [...lanes.values()],
        tests: [...tests],
        visited: queue.length + merged,
        wide: wide ?? budget,
      });
    }
    return results;
  }

  return {
    paths,
    text,
    units,
    trace,
    literalUnits,
    literalSites,
    listReaders,
    exportUsers,
    /** A start's own extra callers, for `--explain` and the selector's tests. */
    extraOf: (start: Start) => startExtra(start),
    inProgram: (path: string) =>
      program().getSourceFile(abs(path)) !== undefined,
    asked: () => asked,
    unreferenced: () => [...unreferenced],
  };
}
