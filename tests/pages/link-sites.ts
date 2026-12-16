/**
 * Every place the shipped code builds an address on a host, found by what the code does rather
 * than by what a function is called (the guards round, GDC1). Four kinds:
 *
 * - `origin`: a template that starts with an origin, `${origin}/grant/${token}`. An origin is a
 *   call to a function `shared/environment/origin.ts` or `core/net/origin.ts` exports, a value
 *   named for one (`input.origin`, `opsOrigin()`), a name set from either in the same file, or a
 *   name set from a function that is itself one of these builders (`${link}/card.png`).
 * - `url`: `new URL("/a/path", base)`, an absolute path put on some host, or any path put on an
 *   origin, `new URL(`a/${b}`, origin)`.
 * - `origin` also covers `origin + path` whatever the path is, `[origin, "a", b].join("/")`, and a
 *   parameter that some call hands an origin (`build(publicWebOrigin(), token)` makes the first
 *   parameter of the `build` that call reaches, in its own file or the one it is imported from,
 *   an origin) (decision GDV4).
 * - `redirect`: a path a response sends the browser to (`redirect`, `seeOther`, a `location`).
 * - `grant`: where a one-time link lands once spent (`mintWebGrant`'s `target`, `sendWebLink`'s).
 * - `webhook`: the one path the operator's tool lets a vendor be pointed at
 *   (`url.pathname !== "/webhooks/telegram"`).
 *
 * Each site is keyed by its file, its kind and its code with every `${...}` emptied, so the
 * registry (`tests/pages/link-registry.ts`) can claim it and a changed template is a new site.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import * as coreOrigin from "@core/net/origin";
import * as sharedOrigin from "@shared/environment/origin";
import { treeFiles } from "../source/tree-files";

type LinkSiteKind = "origin" | "url" | "redirect" | "grant" | "webhook";

export interface LinkSite {
  readonly file: string;
  readonly kind: LinkSiteKind;
  /** The code with each `${...}` emptied to `${}`: `${}/grant/${}`. */
  readonly code: string;
  readonly line: number;
  /** A template's literal pieces, in order, for filling it with made-up values. */
  readonly pieces: readonly string[];
}

/** Where shipped code lives. Scripts and tests build addresses to this machine, not to a phone. */
const roots = [
  "agent",
  "app",
  "core",
  "compose",
  "db",
  "web",
  "shared",
  "config",
  "adapters",
  "proxy.ts",
  // The operator's tool, which points a vendor at us and asks our routes from outside.
  "scripts/ctl",
];

/** The functions that answer with an address of ours, from the two modules that own them. */
const originFunctions = new Set([
  ...Object.keys(sharedOrigin),
  ...Object.keys(coreOrigin),
]);

const namedForOrigin = /origin$/iu;

function shippedFiles() {
  // Walked without git, as git would list them: the check image has no .git (cold audit 163).
  return treeFiles(...roots).filter(
    (file) =>
      /\.tsx?$/u.test(file) &&
      !/(?:^|\/)tests?\/|\.test\.tsx?$|\.d\.ts$/u.test(file)
  );
}

function unwrap(node: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isAwaitExpression(node)
  ) {
    return unwrap(node.expression);
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
  ) {
    return unwrap(node.left);
  }
  return node;
}

function calleeName(node: ts.CallExpression) {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return undefined;
}

/** A template's code with each `${...}` emptied. */
function templateOf(
  node: ts.TemplateExpression | ts.NoSubstitutionTemplateLiteral
) {
  if (ts.isNoSubstitutionTemplateLiteral(node)) {
    return { code: node.text, pieces: [node.text] };
  }
  const pieces = [
    node.head.text,
    ...node.templateSpans.map((span) => span.literal.text),
  ];
  return { code: pieces.join("${}"), pieces };
}

function startsAPath(node: ts.Expression) {
  const value = unwrap(node);
  if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) {
    return value.text.startsWith("/");
  }
  return ts.isTemplateExpression(value) && value.head.text.startsWith("/");
}

function pathTemplate(node: ts.Expression) {
  const value = unwrap(node);
  if (ts.isStringLiteral(value))
    return { code: value.text, pieces: [value.text] };
  if (
    ts.isTemplateExpression(value) ||
    ts.isNoSubstitutionTemplateLiteral(value)
  ) {
    return templateOf(value);
  }
  return undefined;
}

interface Parsed {
  readonly file: string;
  readonly source: ts.SourceFile;
}

function parse(files: readonly string[]) {
  const parsed: Parsed[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    // Cheap first: a file that names none of these builds no address.
    if (
      !/origin|Origin|new URL\(|redirect|seeOther|location:|mintWebGrant|sendWebLink|pathname/u.test(
        text
      )
    ) {
      continue;
    }
    parsed.push({
      file,
      source: ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true),
    });
  }
  return parsed;
}

/** The name a function or a const arrow is declared under, for the builders' own names. */
function enclosingFunctionName(node: ts.Node) {
  let at = node.parent;
  while (!ts.isSourceFile(at)) {
    if (ts.isFunctionDeclaration(at) && at.name) return at.name.text;
    if (
      (ts.isArrowFunction(at) || ts.isFunctionExpression(at)) &&
      ts.isVariableDeclaration(at.parent) &&
      ts.isIdentifier(at.parent.name)
    ) {
      return at.parent.name.text;
    }
    if (ts.isMethodDeclaration(at) && ts.isIdentifier(at.name)) {
      return at.name.text;
    }
    at = at.parent;
  }
  return undefined;
}

/** The pieces of a joined array: each literal as text, anything else as a value. */
function joinedTemplate(elements: readonly ts.Expression[], separator: string) {
  // The text since the last value, and the pieces closed before it.
  let open = "";
  const closed: string[] = [];
  elements.forEach((element, index) => {
    const value = unwrap(element);
    const glue = index === 0 ? "" : separator;
    if (
      ts.isStringLiteral(value) ||
      ts.isNoSubstitutionTemplateLiteral(value)
    ) {
      open += `${glue}${value.text}`;
    } else {
      closed.push(`${open}${glue}`);
      open = "";
    }
  });
  const pieces = [...closed, open];
  return { code: pieces.join("${}"), pieces };
}

/** The file a module specifier names, through the repository's `@x/` aliases or a relative path. */
function moduleFile(from: string, specifier: string) {
  const { root, rest } =
    /^@(?<root>[a-z]+)\/(?<rest>.+)$/u.exec(specifier)?.groups ?? {};
  const base =
    root !== undefined && rest !== undefined
      ? `${root}/${rest}`
      : specifier.startsWith(".")
        ? path.join(path.dirname(from), specifier)
        : undefined;
  if (base === undefined) return undefined;
  return [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base].find(
    (candidate) => existsSync(candidate)
  );
}

/** Each name a file imports, keyed to the file and the name it is declared under there. */
function importsOf(file: string, source: ts.SourceFile) {
  const imported = new Map<string, string>();
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    )
      continue;
    const from = moduleFile(file, statement.moduleSpecifier.text);
    const bindings = statement.importClause?.namedBindings;
    if (from === undefined || !bindings || !ts.isNamedImports(bindings))
      continue;
    for (const element of bindings.elements) {
      imported.set(
        element.name.text,
        `${from}#${(element.propertyName ?? element.name).text}`
      );
    }
  }
  return imported;
}

/** A function's parameters and the name it is declared under, for one some call hands an origin. */
function declaredFunction(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
    return node.name && ts.isIdentifier(node.name)
      ? { name: node.name.text, parameters: node.parameters }
      : undefined;
  }
  if (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isVariableDeclaration(node.parent) &&
    ts.isIdentifier(node.parent.name)
  ) {
    return { name: node.parent.name.text, parameters: node.parameters };
  }
  return undefined;
}

function sitesOf(
  { file, source }: Parsed,
  builders: ReadonlySet<string>,
  found: LinkSite[],
  names: Set<string>,
  originParameters: ReadonlyMap<string, ReadonlySet<number>>,
  handedOrigins: Map<string, Set<number>>
) {
  /** Names set, anywhere in this file, from an origin or a builder. */
  const setFromOrigin = new Set<string>();
  const imported = importsOf(file, source);
  const isOrigin = (node: ts.Expression): boolean => {
    const value = unwrap(node);
    if (ts.isCallExpression(value)) {
      const name = calleeName(value);
      return (
        name !== undefined &&
        (originFunctions.has(name) ||
          builders.has(name) ||
          namedForOrigin.test(name))
      );
    }
    if (ts.isIdentifier(value)) {
      return namedForOrigin.test(value.text) || setFromOrigin.has(value.text);
    }
    if (ts.isPropertyAccessExpression(value)) {
      return namedForOrigin.test(value.name.text);
    }
    return false;
  };
  const collectNames = (node: ts.Node) => {
    // A parameter some call hands an origin is an origin inside its function.
    const declared = declaredFunction(node);
    const positions =
      declared === undefined
        ? undefined
        : originParameters.get(`${file}#${declared.name}`);
    if (declared !== undefined && positions !== undefined) {
      declared.parameters.forEach((parameter, index) => {
        if (positions.has(index) && ts.isIdentifier(parameter.name))
          setFromOrigin.add(parameter.name.text);
      });
    }
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isOrigin(node.initializer)
    ) {
      setFromOrigin.add(node.name.text);
    }
    ts.forEachChild(node, collectNames);
  };
  // Twice, so a name set from a name set from an origin is found too.
  collectNames(source);
  collectNames(source);

  const add = (
    node: ts.Node,
    kind: LinkSiteKind,
    template: { readonly code: string; readonly pieces: readonly string[] }
  ) => {
    found.push({
      file,
      kind,
      code: template.code,
      pieces: template.pieces,
      line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
    });
    const name = enclosingFunctionName(node);
    if (name !== undefined && kind === "origin") names.add(name);
  };

  const visit = (node: ts.Node) => {
    // `${origin}/a/${b}`, `${origin}${somePath}`, and `open ${origin}/ops/${page}`: an origin
    // followed by a path, or by another value at once.
    if (
      ts.isTemplateExpression(node) &&
      node.templateSpans.some(
        (span, index) =>
          isOrigin(span.expression) &&
          (span.literal.text.startsWith("/") ||
            (span.literal.text === "" && index < node.templateSpans.length - 1))
      )
    ) {
      add(node, "origin", templateOf(node));
    }
    // origin + "/a", and origin + anything: a path held in a value is a link too.
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      isOrigin(node.left)
    ) {
      const right = pathTemplate(node.right);
      add(
        node,
        "origin",
        right
          ? { code: `\${}${right.code}`, pieces: ["", ...right.pieces] }
          : { code: "${}${}", pieces: ["", "", ""] }
      );
    }
    // new URL("/a", base), and new URL(anything, origin)
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "URL" &&
      node.arguments?.length === 2 &&
      node.arguments[0] &&
      node.arguments[1] &&
      (startsAPath(node.arguments[0]) || isOrigin(node.arguments[1]))
    ) {
      const template = pathTemplate(node.arguments[0]) ?? {
        code: "${}",
        pieces: ["", ""],
      };
      add(node, "url", template);
    }
    if (ts.isCallExpression(node)) {
      const name = calleeName(node);
      const first = node.arguments[0];
      // [origin, "a", b].join("/")
      if (
        name === "join" &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isArrayLiteralExpression(unwrap(node.expression.expression))
      ) {
        const array = unwrap(node.expression.expression);
        const glue = first === undefined ? undefined : unwrap(first);
        const separator = glue && ts.isStringLiteral(glue) ? glue.text : ",";
        if (
          ts.isArrayLiteralExpression(array) &&
          array.elements[0] &&
          isOrigin(array.elements[0])
        ) {
          add(node, "origin", joinedTemplate(array.elements, separator));
        }
      }
      // A call that hands an origin to a function makes that parameter an origin, in the file
      // that declares the function: this one, or the one it is imported from.
      if (ts.isIdentifier(node.expression)) {
        const callee = node.expression.text;
        const key = imported.get(callee) ?? `${file}#${callee}`;
        node.arguments.forEach((argument, index) => {
          if (!isOrigin(argument)) return;
          const positions = handedOrigins.get(key) ?? new Set<number>();
          positions.add(index);
          handedOrigins.set(key, positions);
        });
      }
      // redirect("/a"), seeOther("/a")
      if (
        (name === "redirect" || name === "seeOther") &&
        first &&
        startsAPath(first)
      ) {
        const template = pathTemplate(first);
        if (template) add(node, "redirect", template);
      }
      // sendWebLink(auth, label, words, "/a"), and mintWebGrant(db, { target: "/a" })
      const target =
        name === "sendWebLink"
          ? node.arguments[3]
          : name === "mintWebGrant"
            ? node.arguments
                .filter(ts.isObjectLiteralExpression)
                .flatMap((object) => object.properties)
                .filter(ts.isPropertyAssignment)
                .find(
                  (property) =>
                    ts.isIdentifier(property.name) &&
                    property.name.text === "target"
                )?.initializer
            : undefined;
      if (target) {
        const template = pathTemplate(target);
        const call = unwrap(target);
        if (template) add(node, "grant", template);
        else if (ts.isCallExpression(call)) {
          add(node, "grant", {
            code: `${calleeName(call) ?? "?"}(...)`,
            pieces: [],
          });
        }
      }
    }
    // `url.pathname !== "/webhooks/a"`: the one path our tooling lets a vendor be pointed at.
    if (
      file.startsWith("scripts/ctl/") &&
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === "pathname" &&
      ts.isStringLiteral(node.right) &&
      node.right.text.startsWith("/")
    ) {
      add(node, "webhook", {
        code: node.right.text,
        pieces: [node.right.text],
      });
    }
    // { location: "/a" } in a response's headers
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "location" &&
      startsAPath(node.initializer)
    ) {
      const template = pathTemplate(node.initializer);
      if (template) add(node, "redirect", template);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

/**
 * Every site in the shipped code, sorted. A builder's own name makes a value set from it an origin
 * too (`const link = madeFileLink(token)`), so the walk runs until no new builder turns up.
 */
export function linkSites(): readonly LinkSite[] {
  return sitesIn(parse(shippedFiles()));
}

/** The sites in some parsed files, until no new builder and no new origin parameter turns up. */
function sitesIn(parsed: readonly Parsed[]): readonly LinkSite[] {
  let builders = new Set<string>();
  let originParameters = new Map<string, ReadonlySet<number>>();
  for (;;) {
    const found: LinkSite[] = [];
    const names = new Set<string>();
    const handed = new Map<string, Set<number>>();
    for (const file of parsed)
      sitesOf(file, builders, found, names, originParameters, handed);
    const sameParameters = [...handed].every(([name, positions]) =>
      [...positions].every((index) => originParameters.get(name)?.has(index))
    );
    if ([...names].every((name) => builders.has(name)) && sameParameters) {
      return found.toSorted(
        (a, b) => a.file.localeCompare(b.file) || a.line - b.line
      );
    }
    builders = new Set([...builders, ...names]);
    originParameters = new Map(
      [...new Set([...originParameters.keys(), ...handed.keys()])].map(
        (name) => [
          name,
          new Set([
            ...(originParameters.get(name) ?? []),
            ...(handed.get(name) ?? []),
          ]),
        ]
      )
    );
  }
}

/** The sites in source texts given here, as the walk reads shipped files: for planted code. */
export function linkSitesInTexts(
  texts: ReadonlyMap<string, string>
): readonly LinkSite[] {
  return sitesIn(
    [...texts].map(([file, text]) => ({
      file,
      source: ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true),
    }))
  );
}

/** The key a registry claims a site by. */
export function siteKey(site: Pick<LinkSite, "file" | "kind" | "code">) {
  return `${site.file} ${site.kind} ${site.code}`;
}
