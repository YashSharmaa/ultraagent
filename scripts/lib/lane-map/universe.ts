/**
 * Every surface the product declares, read by AST from the tree, so the lane map names only
 * surfaces that exist and the selector and the map speak of the same things (AFG41):
 * - tools: the model-facing names of the tools table (`config/tools.ts` and the tables it spreads
 *   in), whose rule is that a tool not listed is not offered at all, its `x__*` rows as prefixes, and
 *   each subagent's own tools (`agent/subagents/<agent>/tools/<name>.ts`);
 * - routes: every route a channel declares (`POST("/path", ...)` and its `path:`), which stands for
 *   that channel (`channel:<id>`), and every `route.ts` and `page.tsx` of the web app, which stands
 *   for `route:<pattern>` as the selector names it (groups dropped, `[param]` kept); the landing
 *   site's pages (`site/src/<page>.html`) stand for `page:/` and `page:/<page>`;
 * - jobs: what a route's handler (or each case of its `switch (params.<x>)`) runs of a composition's
 *   `...Jobs` export, as the selector names them (`job:ledgerJobs`);
 * - schedules: `agent/schedules/<id>.ts`, each tied to the routes and cases that call what it calls;
 * - each tool's home as the selector places a change: `tool:<file>` for `agent/tools/<file>.ts`,
 *   whose registered ids or keys name it, and `tool:<agent>` for a subagent's own tools;
 * - ctl commands: the usage text of `scripts/ctl/commands.ts`.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";
import {
  calleeText,
  calleesUnder,
  exportedConst,
  importedNames,
  parse,
  propertyName,
  unwrap,
  walk,
} from "./ast.ts";

/** What a route, or one case of its `:<param>`, reaches beyond itself. */
interface Reach {
  schedules: string[];
  jobs: string[];
}

export interface RouteDecl {
  /** The pattern a requested path is matched against: `/files/:token`, `/ops/prompts/:id*`. */
  pattern: string;
  /** The surface ids it stands for, as the selector names them. */
  ids: string[];
  /** The file that declares it. */
  file: string;
  /** What each case of its `switch (params.<param>)` reaches, by the case's label. */
  cases?: { param: string; reach: Map<string, Reach> };
  /** What its handler reaches, where it has no such switch. */
  reach?: Reach;
}

export interface Universe {
  tools: Set<string>;
  /** Where a change places each tool, as the selector names it (`tool:documents`). */
  toolHomes: Map<string, Set<string>>;
  toolPrefixes: string[];
  routes: RouteDecl[];
  channels: Set<string>;
  schedules: Set<string>;
  ctl: Set<string>;
  /** What the read could not resolve, said plainly (a computed tools table, say). */
  notes: string[];
}

const methods = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
  "ALL",
]);

function filesUnder(root: string, folder: string, test: RegExp): string[] {
  const found: string[] = [];
  const visit = (at: string) => {
    for (const name of readdirSync(join(root, at))) {
      const path = join(at, name);
      if (statSync(join(root, path)).isDirectory()) {
        if (name === "node_modules" || name.startsWith(".")) continue;
        visit(path);
      } else if (test.test(path)) {
        found.push(path);
      }
    }
  };
  if (existsSync(join(root, folder))) visit(folder);
  return found.toSorted();
}

function baseOf(file: string) {
  return file.slice(file.lastIndexOf("/") + 1).replace(/\.tsx?$/u, "");
}

/** The keys of a tools table, following its spreads into the config files they come from. */
function toolsTable(
  root: string,
  file: string,
  name: string,
  into: Universe,
  seen: Set<string>
) {
  const key = `${file}#${name}`;
  if (seen.has(key)) return;
  seen.add(key);
  const source = parse(root, file);
  const table = exportedConst(source, name);
  if (table === undefined || !ts.isObjectLiteralExpression(table)) {
    into.notes.push(
      `${file}: ${name} is not an object written out (${table === undefined ? "absent" : ts.SyntaxKind[table.kind]}); its tools are read where it is computed, or not at all`
    );
    return;
  }
  const imports = importedNames(source);
  for (const property of table.properties) {
    if (ts.isSpreadAssignment(property)) {
      const spread = unwrap(property.expression);
      if (!ts.isIdentifier(spread)) continue;
      const from = imports.get(spread.text);
      if (from === undefined) continue;
      const target = from.startsWith("@config/")
        ? `config/${from.slice("@config/".length)}.ts`
        : from.startsWith(".")
          ? join(dirname(file), `${from}.ts`)
          : undefined;
      if (target === undefined) continue;
      toolsTable(root, target, spread.text, into, seen);
      continue;
    }
    if (
      !ts.isPropertyAssignment(property) &&
      !ts.isShorthandPropertyAssignment(property)
    ) {
      continue;
    }
    const tool = propertyName(property.name);
    if (tool === undefined) continue;
    if (tool.endsWith("*")) into.toolPrefixes.push(tool.slice(0, -1));
    else into.tools.add(tool);
  }
}

/** `app/ops/(console)/traces/[id]/page.tsx` as the selector names it: `/ops/traces/[id]`. */
export function appRoute(file: string): string {
  const parts = file
    .split("/")
    .slice(1, -1)
    .filter((part) => !(part.startsWith("(") && part.endsWith(")")));
  return `/${parts.join("/")}`;
}

/** The same path as a pattern to match a request against: `/ops/traces/:id`, `/x/:all*`. */
export function matchPattern(route: string): string {
  return route
    .split("/")
    .map((part) =>
      part.startsWith("[...") || part.startsWith("[[...")
        ? `:${part.replace(/[[\].]/gu, "")}*`
        : part.startsWith("[")
          ? `:${part.slice(1, -1)}`
          : part
    )
    .join("/");
}

/** What a set of callees reaches: the schedules that run the same work, and the jobs it runs. */
function reachOf(
  called: Set<string>,
  id: string | undefined,
  work: Map<string, Set<string>>
): Reach {
  const jobs = [...called]
    .map((callee) => callee.split(".")[0] ?? callee)
    .filter((root) => /^[a-z][A-Za-z0-9]*Jobs?$/u.test(root));
  return {
    schedules: schedulesFor(called, id, work),
    jobs: [...new Set(jobs)].toSorted(),
  };
}

/** The case labels of a `switch (params.<param>)` in a handler, with what each case calls. */
function jobsOf(handler: ts.Node, param: string) {
  const cases = new Map<string, Set<string>>();
  walk(handler, (node) => {
    if (!ts.isSwitchStatement(node)) return;
    const on = node.expression;
    if (
      !ts.isPropertyAccessExpression(on) ||
      on.name.text !== param ||
      !ts.isIdentifier(on.expression)
    ) {
      return;
    }
    let pending: string[] = [];
    for (const clause of node.caseBlock.clauses) {
      if (ts.isCaseClause(clause) && ts.isStringLiteral(clause.expression)) {
        pending.push(clause.expression.text);
      }
      if (clause.statements.length === 0) continue;
      const called = new Set<string>();
      for (const statement of clause.statements) {
        for (const callee of calleesUnder(statement)) called.add(callee);
      }
      for (const id of pending) cases.set(id, called);
      pending = [];
    }
  });
  return cases;
}

/** What a schedule calls of what it imports: the work it runs. */
function scheduleWork(root: string, file: string) {
  const source = parse(root, file);
  const imports = importedNames(source);
  const work = new Set<string>();
  walk(source, (node) => {
    if (!ts.isCallExpression(node)) return;
    const text = calleeText(node);
    if (text === undefined) return;
    const head = text.split(".")[0] ?? text;
    const from = imports.get(head);
    if (from === undefined || from.startsWith("eve/")) return;
    work.add(text);
  });
  return work;
}

/**
 * The schedules that run what a route or job calls: one of the same name, and each whose own work
 * (what it calls of what it imports) the handler calls too. A callee three schedules or more share
 * is a utility (`logFailure`), never the work.
 */
function schedulesFor(
  called: Set<string>,
  id: string | undefined,
  schedules: Map<string, Set<string>>
): string[] {
  const shared = new Map<string, number>();
  for (const work of schedules.values()) {
    for (const callee of work)
      shared.set(callee, (shared.get(callee) ?? 0) + 1);
  }
  const found = new Set<string>();
  if (id !== undefined && schedules.has(id)) found.add(id);
  for (const [schedule, work] of schedules) {
    for (const callee of work) {
      if ((shared.get(callee) ?? 0) < 3 && called.has(callee))
        found.add(schedule);
    }
  }
  return [...found].toSorted();
}

/** A tool's name as the selector compares it: lower case, `-` read as `_`. */
function normal(name: string) {
  return name.toLowerCase().replaceAll("-", "_");
}

/** Each tool's home, as the selector places a change: its file under `agent/tools`, or its subagent. */
function toolHomesOf(root: string, universe: Universe) {
  const byNormal = new Map<string, string[]>();
  for (const tool of universe.tools) {
    byNormal.set(normal(tool), [...(byNormal.get(normal(tool)) ?? []), tool]);
  }
  const home = (tool: string, id: string) => {
    const homes = universe.toolHomes.get(tool) ?? new Set<string>();
    homes.add(id);
    universe.toolHomes.set(tool, homes);
  };
  for (const file of filesUnder(
    root,
    "agent/tools",
    /^agent\/tools\/[^/]+\.tsx?$/u
  )) {
    const id = `tool:${baseOf(file)}`;
    walk(parse(root, file), (node) => {
      let name: string | undefined;
      // A registered id (`"tool/make-document"`), or the key a tool is offered under.
      if (
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node)) &&
        node.text.startsWith("tool/")
      ) {
        name = node.text.slice("tool/".length).split(".")[0];
      } else if (
        ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node)
      ) {
        name = propertyName(node.name);
      }
      if (name === undefined) return;
      for (const tool of byNormal.get(normal(name)) ?? []) home(tool, id);
    });
  }
  for (const file of filesUnder(
    root,
    "agent/subagents",
    /\/tools\/[^/]+\.ts$/u
  )) {
    const agent = /^agent\/subagents\/([^/]+)\//u.exec(file)?.[1];
    if (agent !== undefined && !file.includes("/tests/"))
      home(baseOf(file), `tool:${agent}`);
  }
}

export function readUniverse(root: string): Universe {
  const universe: Universe = {
    tools: new Set(),
    toolHomes: new Map(),
    toolPrefixes: [],
    routes: [],
    channels: new Set(),
    schedules: new Set(),
    ctl: new Set(),
    notes: [],
  };
  toolsTable(root, "config/tools.ts", "tools", universe, new Set());
  for (const file of filesUnder(
    root,
    "agent/subagents",
    /\/tools\/[^/]+\.ts$/u
  )) {
    if (!file.includes("/tests/")) universe.tools.add(baseOf(file));
  }

  const scheduleFiles = filesUnder(
    root,
    "agent/schedules",
    /^[^/]+\/[^/]+\/[^/]+\.ts$/u
  );
  const work = new Map<string, Set<string>>();
  for (const file of scheduleFiles) {
    const id = baseOf(file);
    universe.schedules.add(id);
    work.set(id, scheduleWork(root, file));
  }

  for (const file of filesUnder(
    root,
    "agent/channels",
    /^[^/]+\/[^/]+\/[^/]+\.ts$/u
  )) {
    const channel = baseOf(file);
    universe.channels.add(channel);
    const source = parse(root, file);
    walk(source, (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        methods.has(node.expression.text)
      ) {
        const [path, handler] = node.arguments;
        if (path === undefined || !ts.isStringLiteral(path)) return;
        if (!path.text.startsWith("/")) return;
        const decl: RouteDecl = {
          pattern: path.text,
          ids: [`channel:${channel}`],
          file,
        };
        const param = /:([A-Za-z]+)$/u.exec(path.text)?.[1];
        if (handler !== undefined) {
          if (param !== undefined) {
            const cases = jobsOf(handler, param);
            if (cases.size > 0) {
              const reach = new Map<string, Reach>();
              for (const [id, called] of cases) {
                reach.set(id, reachOf(called, id, work));
              }
              decl.cases = { param, reach };
            }
          }
          if (decl.cases === undefined) {
            decl.reach = reachOf(calleesUnder(handler), undefined, work);
          }
        }
        universe.routes.push(decl);
      }
      if (
        ts.isPropertyAssignment(node) &&
        propertyName(node.name) === "path" &&
        ts.isStringLiteral(node.initializer) &&
        node.initializer.text.startsWith("/")
      ) {
        universe.routes.push({
          pattern: node.initializer.text,
          ids: [`channel:${channel}`],
          file,
        });
      }
    });
  }

  for (const file of filesUnder(root, "app", /\/(route\.tsx?|page\.tsx?)$/u)) {
    const route = appRoute(file);
    universe.routes.push({
      pattern: matchPattern(route),
      ids: [`route:${route}`],
      file,
    });
  }
  for (const file of filesUnder(
    root,
    "site/src",
    /^site\/src\/[^/]+\.html$/u
  )) {
    const page = baseOf(file).replace(/\.html$/u, "");
    const path = page === "index" ? "/" : `/${page}`;
    universe.routes.push({ pattern: path, ids: [`page:${path}`], file });
  }

  toolHomesOf(root, universe);

  // The commands `runCtl` answers: the case labels of its `switch (command)`.
  walk(parse(root, "scripts/ctl/commands.ts"), (node) => {
    if (
      !ts.isSwitchStatement(node) ||
      !ts.isIdentifier(node.expression) ||
      node.expression.text !== "command"
    ) {
      return;
    }
    for (const clause of node.caseBlock.clauses) {
      if (ts.isCaseClause(clause) && ts.isStringLiteral(clause.expression)) {
        universe.ctl.add(clause.expression.text);
      }
    }
  });
  if (universe.ctl.size === 0) {
    universe.notes.push(
      "scripts/ctl/commands.ts: no switch (command), so no ctl command is known"
    );
  }
  return universe;
}
