/**
 * A harness that reads one entry of a product table by id, narrowed to the entries it can read
 * (AFG51). `scripts/lib/live-budget.ts`, the harness of every lane with a live budget, prices a call
 * with `adapterRegistry.find(({ id }) => id === priceListFor(model))?.pricing`, and `priceListFor`
 * returns one of three ids. Reached through the registry, a change to any of the registry's 200
 * adapter definitions picked every such lane. It is plumbing for all but those three: so the
 * registry's edge to that reader is cut, and each definition whose id the reader can return reaches
 * the reader directly, as does a change to the registry itself.
 *
 * The narrowing holds only while the reader's own code proves it, read here by AST each time: every
 * use of the table in the reader is `table.find(({ id }) => id === f(...))`, and `f` is a function of
 * the reader's own file whose every return is a string literal. Otherwise nothing is narrowed. A
 * definition whose id cannot be read (no `adapterId: "<id>"` in its file) counts as one the reader
 * can return.
 */
import ts from "typescript";

export interface NarrowedReader {
  /** The product table: its file and top-level declaration. */
  readonly table: { readonly file: string; readonly key: string };
  /** The harness file that reads it by id. */
  readonly reader: string;
}

/** Every reader narrowed this way. A reader not here, or one whose code no longer proves it, is not. */
export const narrowedReaders: readonly NarrowedReader[] = [
  {
    table: { file: "compose/registry.ts", key: "adapterRegistry" },
    reader: "scripts/lib/live-budget.ts",
  },
];

/** The string literals every return of a function can give, or undefined if one is not a literal. */
function returnedLiterals(fn: ts.FunctionDeclaration): string[] | undefined {
  const found: string[] = [];
  // Set from inside the walk, so held in an object the checker does not narrow.
  const state = { other: false };
  const literal = (expression: ts.Expression | undefined) => {
    if (expression === undefined) {
      state.other = true;
      return;
    }
    let at = expression;
    while (ts.isParenthesizedExpression(at)) {
      at = at.expression;
    }
    if (ts.isStringLiteral(at) || ts.isNoSubstitutionTemplateLiteral(at)) {
      found.push(at.text);
    } else if (ts.isConditionalExpression(at)) {
      literal(at.whenTrue);
      literal(at.whenFalse);
    } else {
      state.other = true;
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isReturnStatement(node)) {
      literal(node.expression);
    }
    if (!ts.isFunctionLike(node) || node === fn) {
      node.forEachChild(visit);
    }
  };
  visit(fn);
  return state.other || found.length === 0 ? undefined : [...new Set(found)];
}

/**
 * The ids a reader can look a table up by, when every use of the table's name in it is
 * `name.find(({ id }) => id === f(...))` with `f` returning literals alone; otherwise undefined.
 */
export function idsReadBy(reader: ts.SourceFile, tableName: string) {
  const functions = new Map<string, ts.FunctionDeclaration>();
  for (const statement of reader.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
      functions.set(statement.name.text, statement);
    }
  }
  const ids = new Set<string>();
  const state = { uses: 0, proved: true };
  const visit = (node: ts.Node) => {
    if (
      ts.isIdentifier(node) &&
      node.text === tableName &&
      !ts.isImportSpecifier(node.parent) &&
      !ts.isImportClause(node.parent)
    ) {
      state.uses += 1;
      const access = node.parent;
      const call = access.parent;
      const predicate =
        ts.isPropertyAccessExpression(access) &&
        access.expression === node &&
        access.name.text === "find" &&
        ts.isCallExpression(call) &&
        call.expression === access
          ? call.arguments[0]
          : undefined;
      const read =
        predicate !== undefined && ts.isArrowFunction(predicate)
          ? idPredicate(predicate, functions)
          : undefined;
      if (read === undefined) {
        state.proved = false;
      } else {
        for (const id of read) {
          ids.add(id);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(reader);
  return state.proved && state.uses > 0 ? [...ids] : undefined;
}

/** `({ id }) => id === f(...)`: the literals `f` returns. */
function idPredicate(
  arrow: ts.ArrowFunction,
  functions: ReadonlyMap<string, ts.FunctionDeclaration>
) {
  const [parameter] = arrow.parameters;
  if (
    arrow.parameters.length !== 1 ||
    parameter === undefined ||
    !ts.isObjectBindingPattern(parameter.name) ||
    parameter.name.elements.length !== 1
  ) {
    return undefined;
  }
  const [element] = parameter.name.elements;
  if (
    element === undefined ||
    !ts.isIdentifier(element.name) ||
    element.name.text !== "id" ||
    element.propertyName !== undefined
  ) {
    return undefined;
  }
  const body = arrow.body;
  if (
    !ts.isBinaryExpression(body) ||
    body.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken
  ) {
    return undefined;
  }
  const [left, right] = [body.left, body.right];
  const other =
    ts.isIdentifier(left) && left.text === "id"
      ? right
      : ts.isIdentifier(right) && right.text === "id"
        ? left
        : undefined;
  if (
    other === undefined ||
    !ts.isCallExpression(other) ||
    !ts.isIdentifier(other.expression)
  ) {
    return undefined;
  }
  const fn = functions.get(other.expression.text);
  return fn === undefined ? undefined : returnedLiterals(fn);
}

/** The id a definition's own file gives it (`adapterId: "<id>"`), where it says one alone. */
export function definitionIds(text: string) {
  return [
    ...new Set(
      [...text.matchAll(/\badapterId:\s*["'`]([a-z0-9-]+)["'`]/gu)].map(
        (match) => match[1] ?? ""
      )
    ),
  ];
}
