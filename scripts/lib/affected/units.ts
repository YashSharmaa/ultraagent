/**
 * The units a change is measured in: every top-level declaration of a TypeScript file, and the
 * members of its classes, interfaces, enums and structural object literals (a top-level value's,
 * a nested value's, or the literal a top-level factory returns), and the keys of a zod schema's
 * shapes (GTM40). A unit's text is its tokens with
 * comments and layout dropped and its member units cut out, so a comment or a reformat changes
 * nothing, and an edit inside one member changes that member alone (aff-select, AFG1 to AFG3).
 */
import ts from "typescript";

export interface Unit {
  /** Stable within a file: `name`, `Class.member`, `settings.signUp.ttl`, `default`, `module:<n>`. */
  readonly key: string;
  readonly kind: "declaration" | "member" | "module";
  /** The container's key, for a member. */
  readonly parent: string | undefined;
  /** Where to ask for references: a name, or nothing for a module-level statement. */
  readonly names: readonly number[];
  /** What the unit covers, for placing a reference inside it. */
  readonly spans: readonly (readonly [number, number])[];
  /** Its own tokens, members cut out. */
  readonly text: string;
}

export interface UnitChange {
  readonly key: string;
  readonly change: "changed" | "added" | "removed";
  readonly kind: Unit["kind"];
  readonly parent: string | undefined;
}

const jsDocFirst = ts.SyntaxKind.FirstJSDocNode;
const jsDocLast = ts.SyntaxKind.LastJSDocNode;

function scriptKind(path: string) {
  if (path.endsWith(".tsx")) {
    return ts.ScriptKind.TSX;
  }
  if (/\.[cm]?js$/u.test(path)) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

export function parse(path: string, text: string) {
  return ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(path)
  );
}

/** Syntax errors in a text: a file that does not parse cannot be placed. */
export function parseErrors(path: string, text: string) {
  const out = ts.transpileModule(text, {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.Preserve,
      target: ts.ScriptTarget.ESNext,
    },
  });
  return out.diagnostics?.length ?? 0;
}

/** A member's name, for the kinds of member a unit is made of. */
export function nameOf(member: ts.Node): ts.PropertyName | undefined {
  if (
    ts.isClassElement(member) ||
    ts.isTypeElement(member) ||
    ts.isEnumMember(member)
  ) {
    return member.name;
  }
  if (
    ts.isPropertyAssignment(member) ||
    ts.isShorthandPropertyAssignment(member) ||
    ts.isMethodDeclaration(member) ||
    ts.isGetAccessorDeclaration(member) ||
    ts.isSetAccessorDeclaration(member)
  ) {
    return member.name;
  }
  return undefined;
}

/** Strips what does not change a value: parentheses, `as`, `satisfies`, `!`, `Object.freeze`. */
function unwrap(node: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node)
  ) {
    return unwrap(node.expression);
  }
  if (
    ts.isCallExpression(node) &&
    node.arguments.length === 1 &&
    node.expression.getText() === "Object.freeze"
  ) {
    const [argument] = node.arguments;
    return argument === undefined ? node : unwrap(argument);
  }
  return node;
}

function memberName(name: ts.PropertyName | undefined, file: ts.SourceFile) {
  if (name === undefined) {
    return undefined;
  }
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNumericLiteral(name) ||
    ts.isPrivateIdentifier(name)
  ) {
    return name.text;
  }
  return `[${name.getText(file)}]`;
}

/** The object literals a function hands back directly: `=> ({...})` or a `return {...}` in its body. */
function returnedLiterals(
  body: ts.ConciseBody | undefined
): ts.ObjectLiteralExpression[] {
  if (body === undefined) {
    return [];
  }
  if (!ts.isBlock(body)) {
    const value = unwrap(body);
    return ts.isObjectLiteralExpression(value) ? [value] : [];
  }
  return body.statements.flatMap((statement) => {
    if (
      !ts.isReturnStatement(statement) ||
      statement.expression === undefined
    ) {
      return [];
    }
    const value = unwrap(statement.expression);
    return ts.isObjectLiteralExpression(value) ? [value] : [];
  });
}

/** The names a file binds from zod (`import { z } from "zod"`, `import * as z from "zod/v4"`). */
export function zodNames(file: ts.SourceFile) {
  const names = new Set<string>();
  for (const statement of file.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !/^zod(?:\/|$)/u.test(statement.moduleSpecifier.text) ||
      statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
    ) {
      continue;
    }
    const clause = statement.importClause;
    if (clause?.name !== undefined) {
      names.add(clause.name.text);
    }
    const bindings = clause?.namedBindings;
    if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
      names.add(bindings.name.text);
    } else if (bindings !== undefined) {
      for (const element of bindings.elements) {
        if (!element.isTypeOnly) {
          names.add(element.name.text);
        }
      }
    }
  }
  return names;
}

/** The identifier a call chain starts from: `z` in `z.object({}).default({})`. */
function chainRoot(expression: ts.Expression): ts.Identifier | undefined {
  const at = unwrap(expression);
  if (ts.isIdentifier(at)) {
    return at;
  }
  if (ts.isPropertyAccessExpression(at)) {
    return chainRoot(at.expression);
  }
  if (ts.isCallExpression(at)) {
    return chainRoot(at.expression);
  }
  return undefined;
}

/** Whether a call builds a zod schema: its chain starts at a name the file binds from zod. */
export function isZodCall(node: ts.Node, zod: ReadonlySet<string>) {
  if (zod.size === 0 || !ts.isCallExpression(node)) {
    return false;
  }
  const root = chainRoot(node.expression);
  return root !== undefined && zod.has(root.text);
}

/**
 * The zod methods whose object argument is a shape, read by key (`z.object({ a })`, `.extend({ b })`),
 * or a value of that shape (`.default({ a: "x" })`), whose keys are the same keys.
 */
const keyedArguments = new Set([
  "object",
  "strictObject",
  "looseObject",
  "interface",
  "extend",
  "safeExtend",
  "default",
  "prefault",
  "catch",
]);

/**
 * The object literals a zod schema reads by key (GTM40): the shape handed to `z.object`, and the
 * shapes of the schemas it wraps (`.default(...)`, `.optional()`, `z.record(k, z.object(...))`,
 * `z.array(z.object(...))`). Each key is a unit of its own, so a key added or changed starts there
 * and is reached through its readers, not through every use of the schema.
 */
function zodLiterals(call: ts.CallExpression): ts.ObjectLiteralExpression[] {
  const callee = call.expression;
  const method = ts.isPropertyAccessExpression(callee)
    ? callee.name.text
    : ts.isIdentifier(callee)
      ? callee.text
      : "";
  const receiver = ts.isPropertyAccessExpression(callee)
    ? unwrap(callee.expression)
    : undefined;
  const out =
    receiver !== undefined && ts.isCallExpression(receiver)
      ? zodLiterals(receiver)
      : [];
  for (const argument of call.arguments) {
    const inner = unwrap(argument);
    if (ts.isObjectLiteralExpression(inner) && keyedArguments.has(method)) {
      out.push(inner);
    } else if (ts.isCallExpression(inner)) {
      // A schema handed to a zod call: `z.array(z.object(...))`, `z.union([a.extend({...})])`.
      out.push(...zodLiterals(inner));
    } else if (ts.isArrayLiteralExpression(inner)) {
      for (const element of inner.elements) {
        const one = unwrap(element);
        if (ts.isCallExpression(one)) {
          out.push(...zodLiterals(one));
        }
      }
    }
  }
  return out;
}

/** Whether a call chain extends a schema's shape: `base.extend({ ... }).superRefine(...)`. */
function extendsKeys(call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee)) {
    return false;
  }
  if (callee.name.text === "extend" || callee.name.text === "safeExtend") {
    return true;
  }
  const receiver = unwrap(callee.expression);
  return ts.isCallExpression(receiver) && extendsKeys(receiver);
}

/**
 * The structural object literals a value holds: itself, or what a function value returns. In the
 * composition root (`wiring`), an options object handed to a factory is structural too, so a
 * reference inside one of its members stays with that member and passes on through the option's
 * type to the code that calls it, not to everything the factory builds. A zod schema's shapes are
 * structural everywhere (GTM40).
 */
function literalsOf(
  value: ts.Expression | undefined,
  wiring: boolean,
  zod: ReadonlySet<string> = new Set()
): ts.ObjectLiteralExpression[] {
  if (value === undefined) {
    return [];
  }
  const inner = unwrap(value);
  if (ts.isObjectLiteralExpression(inner)) {
    return [inner];
  }
  if (ts.isArrowFunction(inner) || ts.isFunctionExpression(inner)) {
    return returnedLiterals(inner.body);
  }
  if (
    ts.isCallExpression(inner) &&
    (isZodCall(inner, zod) || (zod.size > 0 && extendsKeys(inner)))
  ) {
    return zodLiterals(inner);
  }
  if (wiring && (ts.isCallExpression(inner) || ts.isNewExpression(inner))) {
    return (inner.arguments ?? []).flatMap((argument) =>
      literalsOf(argument, wiring, zod)
    );
  }
  return [];
}

interface Draft {
  key: string;
  kind: Unit["kind"];
  parent: string | undefined;
  names: number[];
  nodes: ts.Node[];
}

/** Every unit of a file, members after their containers. */
export function unitsOf(file: ts.SourceFile, withText = true): Unit[] {
  const wiring = /(?:^|\/)compose\/[^/]+\.ts$/u.test(file.fileName);
  const zod = zodNames(file);
  const drafts = new Map<string, Draft>();
  const memberNodes = new Set<ts.Node>();
  let unnamed = 0;

  function add(
    key: string,
    kind: Unit["kind"],
    node: ts.Node,
    name: ts.Node | undefined,
    parent?: string
  ) {
    const known = drafts.get(key);
    const at = name === undefined ? [] : [name.getStart(file)];
    if (known === undefined) {
      drafts.set(key, {
        key,
        kind,
        names: at,
        nodes: [node],
        parent,
      });
      return;
    }
    // Overloads and merged declarations share a name: one unit.
    known.names.push(...at);
    known.nodes.push(node);
  }

  function members(
    container: string,
    list: readonly ts.Node[],
    depth: number
  ): void {
    for (const member of list) {
      const name = nameOf(member);
      const label = ts.isConstructorDeclaration(member)
        ? "constructor"
        : memberName(name, file);
      if (label === undefined) {
        continue;
      }
      const key = `${container}.${label}`;
      memberNodes.add(member);
      add(
        key,
        "member",
        member,
        ts.isConstructorDeclaration(member) ? member.getFirstToken(file) : name,
        container
      );
      if (depth > 6) {
        continue;
      }
      if (ts.isPropertyAssignment(member)) {
        for (const literal of literalsOf(member.initializer, wiring, zod)) {
          members(key, literal.properties, depth + 1);
        }
      }
      if (
        ts.isPropertySignature(member) &&
        member.type !== undefined &&
        ts.isTypeLiteralNode(member.type)
      ) {
        members(key, member.type.members, depth + 1);
      }
    }
  }

  /**
   * The declarations directly in a top-level function's body, as units of their own: a reference
   * inside one stays with it, so a composition root's wiring passes on only what each local holds.
   */
  function locals(container: string, body: ts.ConciseBody | undefined) {
    if (body === undefined || !ts.isBlock(body)) {
      return;
    }
    for (const statement of body.statements) {
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name)) {
            // `const { queries, now } = input`: each name its own unit, as each is used apart.
            for (const element of declaration.name.elements) {
              if (
                ts.isBindingElement(element) &&
                ts.isIdentifier(element.name)
              ) {
                memberNodes.add(element);
                add(
                  `${container}/${element.name.text}`,
                  "member",
                  element,
                  element.name,
                  container
                );
              }
            }
            continue;
          }
          const key = `${container}/${declaration.name.text}`;
          memberNodes.add(declaration);
          add(key, "member", declaration, declaration.name, container);
          for (const literal of literalsOf(
            declaration.initializer,
            wiring,
            zod
          )) {
            members(key, literal.properties, 2);
          }
        }
      }
      if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
        const key = `${container}/${statement.name.text}`;
        memberNodes.add(statement);
        add(key, "member", statement, statement.name, container);
      }
    }
  }

  for (const statement of file.statements) {
    if (
      ts.isImportDeclaration(statement) ||
      ts.isImportEqualsDeclaration(statement) ||
      ts.isExportDeclaration(statement) ||
      ts.isEmptyStatement(statement)
    ) {
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const bound = ts.isIdentifier(declaration.name)
          ? [declaration.name]
          : declaration.name.elements.flatMap((element) =>
              ts.isBindingElement(element) && ts.isIdentifier(element.name)
                ? [element.name]
                : []
            );
        const key =
          bound.map((name) => name.text).join(",") ||
          `module:${String(unnamed++)}`;
        add(key, "declaration", declaration, bound[0]);
        for (const extra of bound.slice(1)) {
          drafts.get(key)?.names.push(extra.getStart(file));
        }
        for (const literal of literalsOf(
          declaration.initializer,
          wiring,
          zod
        )) {
          members(key, literal.properties, 1);
        }
        const value =
          declaration.initializer === undefined
            ? undefined
            : unwrap(declaration.initializer);
        if (
          value !== undefined &&
          (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
        ) {
          locals(key, value.body);
        }
      }
      continue;
    }
    if (
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isModuleDeclaration(statement)
    ) {
      const isDefault =
        (ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Default) !==
        0;
      const name = statement.name;
      const key =
        name === undefined
          ? isDefault
            ? "default"
            : `module:${String(unnamed++)}`
          : name.getText(file);
      const defaultKeyword = statement.modifiers?.find(
        (modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword
      );
      add(key, "declaration", statement, name ?? defaultKeyword);
      if (ts.isFunctionDeclaration(statement)) {
        for (const literal of returnedLiterals(statement.body)) {
          members(key, literal.properties, 1);
        }
        locals(key, statement.body);
      }
      if (
        ts.isClassDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement)
      ) {
        members(key, statement.members, 1);
      }
      if (ts.isEnumDeclaration(statement)) {
        members(key, statement.members, 1);
      }
      if (
        ts.isTypeAliasDeclaration(statement) &&
        ts.isTypeLiteralNode(statement.type)
      ) {
        members(key, statement.type.members, 1);
      }
      continue;
    }
    if (ts.isExportAssignment(statement)) {
      const keyword = statement
        .getChildren(file)
        .find((child) => child.kind === ts.SyntaxKind.DefaultKeyword);
      add("default", "declaration", statement, keyword ?? statement.expression);
      for (const literal of literalsOf(statement.expression, wiring, zod)) {
        members("default", literal.properties, 1);
      }
      continue;
    }
    add(`module:${String(unnamed++)}`, "module", statement, undefined);
  }

  return Array.from(drafts.values(), (draft) => ({
    key: draft.key,
    kind: draft.kind,
    parent: draft.parent,
    names: draft.names,
    spans: draft.nodes.map((node) => [node.getStart(file), node.end] as const),
    text: withText
      ? draft.nodes.map((node) => tokens(node, file, memberNodes)).join(" ; ")
      : "",
  }));
}

/**
 * A node's tokens, without comments, layout or the member units inside it. The separator after a
 * member unit goes with it (GTM10): adding or removing a member changes that member alone, not its
 * container by one comma, so the trace starts from the member and its readers. An enum's members
 * keep theirs, since a member added before another renumbers it.
 */
function tokens(node: ts.Node, file: ts.SourceFile, cut: ReadonlySet<ts.Node>) {
  const out: string[] = [];
  const visit = (current: ts.Node, top: boolean) => {
    if (!top && cut.has(current)) {
      return;
    }
    if (current.kind >= jsDocFirst && current.kind <= jsDocLast) {
      return;
    }
    const children = current.getChildren(file);
    if (children.length === 0) {
      const text = file.text.slice(current.getStart(file), current.end);
      out.push(
        current.kind === ts.SyntaxKind.JsxText
          ? text.replaceAll(/\s+/gu, " ").trim()
          : text
      );
      return;
    }
    let previous: ts.Node | undefined;
    for (const child of children) {
      const separatesCut =
        previous !== undefined &&
        cut.has(previous) &&
        !ts.isEnumMember(previous) &&
        (child.kind === ts.SyntaxKind.CommaToken ||
          child.kind === ts.SyntaxKind.SemicolonToken);
      if (!separatesCut) {
        visit(child, false);
      }
      previous = child;
    }
  };
  visit(node, true);
  return out.filter((token) => token !== "").join(" ");
}

/** What changed between two texts of one file, unit by unit. */
export function changedUnits(before: Unit[], after: Unit[]): UnitChange[] {
  const old = new Map(before.map((unit) => [unit.key, unit]));
  const now = new Map(after.map((unit) => [unit.key, unit]));
  const out: UnitChange[] = [];
  for (const unit of after) {
    const was = old.get(unit.key);
    if (was === undefined || was.text !== unit.text) {
      out.push({
        key: unit.key,
        change: was === undefined ? "added" : "changed",
        kind: unit.kind,
        parent: unit.parent,
      });
    }
  }
  for (const unit of before) {
    if (!now.has(unit.key)) {
      out.push({
        key: unit.key,
        change: "removed",
        kind: unit.kind,
        parent: unit.parent,
      });
    }
  }
  return out;
}

/** Each name a file's import or export-from statements bind, and where it comes from. */
function bindingsOf(file: ts.SourceFile | undefined) {
  const imports = new Map<string, string>();
  const exports = new Map<string, string>();
  for (const statement of file?.statements ?? []) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      const from = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (clause?.name !== undefined) {
        imports.set(clause.name.text, `${from}:default`);
      }
      const bindings = clause?.namedBindings;
      if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
        imports.set(bindings.name.text, `${from}:*`);
      } else if (bindings !== undefined) {
        for (const element of bindings.elements) {
          imports.set(
            element.name.text,
            `${from}:${(element.propertyName ?? element.name).text}`
          );
        }
      }
    }
    if (ts.isExportDeclaration(statement)) {
      const from =
        statement.moduleSpecifier !== undefined &&
        ts.isStringLiteral(statement.moduleSpecifier)
          ? statement.moduleSpecifier.text
          : "";
      const clause = statement.exportClause;
      if (clause === undefined) {
        exports.set(`*${from}`, from);
      } else if (ts.isNamespaceExport(clause)) {
        exports.set(clause.name.text, `${from}:*`);
      } else {
        for (const element of clause.elements) {
          exports.set(
            element.name.text,
            `${from}:${(element.propertyName ?? element.name).text}`
          );
        }
      }
    }
  }
  return { imports, exports };
}

/** The names bound in both, each to a different source. */
function movedNames(old: Map<string, string>, now: Map<string, string>) {
  return [...now].flatMap(([name, from]) =>
    old.has(name) && old.get(name) !== from ? [name] : []
  );
}

/**
 * The names whose import or re-export now comes from somewhere else (GTM20): `import { a } from
 * "./x"` made `"./y"`, `import { b as a }` for `import { a }`, `export { c as default } from` for
 * `export { d as default } from`. Statements the units skip, so such a change moved no unit. A name
 * added or removed is not one: its users change with it, or the file does not compile. `stars` are
 * `export * from` statements added or removed, whose names cannot be told apart.
 */
export function rebound(
  before: ts.SourceFile | undefined,
  after: ts.SourceFile | undefined
) {
  const was = bindingsOf(before);
  const is = bindingsOf(after);
  const stars = [...new Set([...was.exports.keys(), ...is.exports.keys()])]
    .filter((key) => key.startsWith("*"))
    .filter((key) => was.exports.has(key) !== is.exports.has(key));
  return {
    imports: movedNames(was.imports, is.imports),
    exports: movedNames(was.exports, is.exports).filter(
      (name) => !name.startsWith("*")
    ),
    stars: stars.map((key) => key.slice(1)),
  };
}

/** The innermost unit that holds a position. */
export function unitAt(units: readonly Unit[], position: number) {
  let best: Unit | undefined;
  let width = Number.POSITIVE_INFINITY;
  for (const unit of units) {
    for (const [start, end] of unit.spans) {
      if (position >= start && position < end && end - start < width) {
        best = unit;
        width = end - start;
      }
    }
  }
  return best;
}
