/**
 * The few AST reads the lane map needs, on one file at a time (`ts.createSourceFile`, no program):
 * the map never loads a whole-project TypeScript program, so it runs in seconds beside anything.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const sources = new Map<string, ts.SourceFile>();

/** A repository file, parsed once per process. */
export function parse(root: string, file: string): ts.SourceFile {
  const key = join(root, file);
  const known = sources.get(key);
  if (known !== undefined) return known;
  const text = readFileSync(key, "utf8");
  const kind = file.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : file.endsWith(".mjs") || file.endsWith(".js")
      ? ts.ScriptKind.JS
      : ts.ScriptKind.TS;
  const source = ts.createSourceFile(
    key,
    text,
    ts.ScriptTarget.Latest,
    true,
    kind
  );
  sources.set(key, source);
  return source;
}

/** Every node under `node`, depth first. */
export function walk(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node);
  node.forEachChild((child) => {
    walk(child, visit);
  });
}

/** An expression with `as`, `satisfies`, `!` and parentheses taken off. */
export function unwrap(node: ts.Expression): ts.Expression {
  let at = node;
  while (
    ts.isAsExpression(at) ||
    ts.isSatisfiesExpression(at) ||
    ts.isParenthesizedExpression(at) ||
    ts.isNonNullExpression(at)
  ) {
    at = at.expression;
  }
  return at;
}

/** A property's name as written, where it is a plain name or a string. */
export function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  if (ts.isNumericLiteral(name)) return name.text;
  return undefined;
}

/** The text a string literal or template holds, with each `${...}` as `hole`. */
export function literalText(node: ts.Node, hole: string): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) {
    return (
      node.head.text +
      node.templateSpans.map((span) => hole + span.literal.text).join("")
    );
  }
  return undefined;
}

/** The exported `const` of that name in a file, its initializer unwrapped. */
export function exportedConst(
  source: ts.SourceFile,
  name: string
): ts.Expression | undefined {
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name) &&
        declaration.name.text === name &&
        declaration.initializer !== undefined
      ) {
        return unwrap(declaration.initializer);
      }
    }
  }
  return undefined;
}

/** Each name a file imports, with the module it names. */
export function importedNames(source: ts.SourceFile): Map<string, string> {
  const names = new Map<string, string>();
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      continue;
    }
    const from = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    if (
      clause === undefined ||
      clause.phaseModifier === ts.SyntaxKind.TypeKeyword
    )
      continue;
    if (clause.name !== undefined) names.set(clause.name.text, from);
    const bindings = clause.namedBindings;
    if (bindings !== undefined && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if (!element.isTypeOnly) names.set(element.name.text, from);
      }
    } else if (bindings !== undefined) {
      names.set(bindings.name.text, from);
    }
  }
  return names;
}

/** What a call calls, as written: `name`, or `object.member` for a member of a named object. */
export function calleeText(call: ts.CallExpression): string | undefined {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression)
  ) {
    return `${callee.expression.text}.${callee.name.text}`;
  }
  return undefined;
}

/** Every callee under `node`, as `calleeText` writes it. */
export function calleesUnder(node: ts.Node): Set<string> {
  const called = new Set<string>();
  walk(node, (at) => {
    if (!ts.isCallExpression(at)) return;
    const text = calleeText(at);
    if (text !== undefined) called.add(text);
  });
  return called;
}

/** The 1-based line a node starts on. */
export function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}
