/**
 * The static lane map (AFG42): each lane's script and its own harness, read by AST, and the
 * surfaces their literals name. A lane's harness is its script and every file of `scripts/`,
 * `tests/helpers/` or `evals/` it imports or starts as a child process; a product file it imports
 * (for a constant it checks against) is recorded by name beside it, never read for surfaces.
 * Read, per literal (a string or a template, each `${...}` a hole):
 * - a tool name of the tools table: the pattern a scripted model's step takes it by
 *   (`/^web_fetch$/u`), a `"name":"<tool>"` inside a literal, or the literal or an object key itself
 *   (for names with `_` or `-` only, so a plain word is never read as a tool);
 * - a path, bare or after an origin or a hole, that a declared route or page matches, with that
 *   route's channel, the job its `:job` names (a hole there takes every job the file names) and the
 *   schedules that run the same work;
 * - `ctl <command>` in an argument list or a `pnpm ctl <command>` line;
 * - `compose.yaml`, a `Dockerfile` or `deploy/...`, which is `deploy`.
 * A lane whose script starts a live budget and scripts no model lets a real model pick its tools,
 * so its map carries `unknown:live-model`; a harness that builds the composition itself carries
 * `unknown:in-process-composition`; a child process the read cannot resolve carries
 * `unknown:spawns ...`; and a lane whose read names nothing carries `unknown:no-surface-read`. Any of
 * them makes the lane picked whenever a change is not clearly elsewhere (fail closed).
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { lineOf, literalText, parse, propertyName, walk } from "./ast.ts";
import type { Evidence, LaneRead } from "./types.ts";
import type { RouteDecl, Universe } from "./universe.ts";

const hole = "\u0000";
const harnessRoots = ["scripts/", "tests/helpers/", "evals/"];
const productRoots = [
  "adapters/",
  "agent/",
  "app/",
  "compose/",
  "config/",
  "core/",
  "db/",
  "shared/",
  "tools/",
  "web/",
];
const aliasRoots = [
  "adapters",
  "agent",
  "app",
  "compose",
  "config",
  "core",
  "db",
  "evals",
  "shared",
  "tests",
  "tools",
  "web",
];

/** The lanes package.json starts: `test:e2e-<lane>` running `scripts/e2e-<file>.ts`. */
export function lanesOf(root: string): { lane: string; script: string }[] {
  const manifest = z
    .object({ scripts: z.record(z.string(), z.string()) })
    .parse(JSON.parse(readFileSync(join(root, "package.json"), "utf8")));
  const lanes: { lane: string; script: string }[] = [];
  for (const [name, command] of Object.entries(manifest.scripts)) {
    const lane = /^test:e2e-([a-z-]+)$/u.exec(name)?.[1];
    const script = /\b(scripts\/e2e-[a-z-]+\.ts)\b/u.exec(command)?.[1];
    if (lane !== undefined && script !== undefined)
      lanes.push({ lane, script });
  }
  return lanes.toSorted((a, b) => a.lane.localeCompare(b.lane));
}

function resolveFile(
  root: string,
  from: string,
  spec: string
): string | undefined {
  let base: string;
  if (spec.startsWith(".")) base = normalize(join(dirname(from), spec));
  else {
    const owner = aliasRoots.find((name) => spec.startsWith(`@${name}/`));
    if (owner !== undefined) base = `${owner}/${spec.slice(owner.length + 2)}`;
    else if (spec === "@db") base = "db/index";
    else return undefined;
  }
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mjs`,
    `${base}/index.ts`,
  ]) {
    const full = join(root, candidate);
    if (existsSync(full) && statSync(full).isFile()) return candidate;
  }
  return undefined;
}

/** The operator's command line is product code a lane runs, never its harness. */
const productScripts = ["scripts/ctl.ts", "scripts/ctl/"];
const isProduct = (file: string) =>
  productRoots.some((r) => file.startsWith(r)) ||
  productScripts.some((r) => file.startsWith(r));
const isHarness = (file: string) =>
  harnessRoots.some((r) => file.startsWith(r)) && !isProduct(file);

/**
 * A file whose paths match this many declared routes is a route table (the ingress's mirror of the
 * Caddyfile), not a lane asking for them, so its routes are not read as exercised.
 */
const routeTableAt = 25;
const isCode = (file: string) => /\.(ts|tsx|mjs|js)$/u.test(file);

/** What one file says, read once for every lane that reaches it. */
interface FileRead {
  imports: { file: string; names: string[] }[];
  spawns: string[];
  unresolved: string[];
  surfaces: Map<string, Evidence>;
  /** Why some of what the file names was not read as exercised. */
  notes: string[];
  live: boolean;
  scripted: boolean;
}

function listFiles(root: string, folder: string): string[] {
  const out: string[] = [];
  const visit = (at: string) => {
    let names: string[];
    try {
      names = readdirSync(join(root, at));
    } catch {
      return;
    }
    for (const name of names) {
      const path = `${at}/${name}`;
      if (name === "node_modules" || name.startsWith(".")) continue;
      if (statSync(join(root, path)).isDirectory()) visit(path);
      else out.push(path);
    }
  };
  visit(folder);
  return out;
}

/** A child process's script, from a literal path that may hold holes. */
function spawnedFiles(
  root: string,
  from: string,
  text: string,
  literals: Set<string>
): string[] | undefined {
  const relative = text.startsWith("./") || text.startsWith("../");
  const base = relative ? normalize(join(dirname(from), text)) : text;
  if (!base.includes(hole)) {
    const file = resolveFile(
      root,
      relative ? from : "",
      relative ? text : `./${base}`
    );
    return file === undefined ? undefined : [file];
  }
  const fixed = base.slice(0, base.indexOf(hole));
  const folder = fixed.slice(0, fixed.lastIndexOf("/"));
  const pattern = new RegExp(
    `^${base
      .split(hole)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
      .join("([^/]+)")}$`,
    "u"
  );
  const found = listFiles(root, folder).filter((file) => {
    const match = pattern.exec(file);
    return match?.slice(1).every((value) => literals.has(value)) === true;
  });
  return found.length > 0 ? found : undefined;
}

function routeMatcher(routes: RouteDecl[]) {
  const compiled = routes.map((route) => ({
    route,
    segments: route.pattern.split("/").filter(Boolean),
  }));
  return (path: string) => {
    const segments = path.split("/").filter(Boolean);
    const matched: { route: RouteDecl; values: string[] }[] = [];
    for (const { route, segments: want } of compiled) {
      const values: string[] = [];
      let ok = true;
      for (let at = 0; at < want.length; at += 1) {
        const pattern = want[at] ?? "";
        const given = segments[at];
        if (pattern.startsWith(":") && pattern.endsWith("*")) {
          ok = given !== undefined;
          values.push(segments.slice(at).join("/"));
          break;
        }
        if (given === undefined) {
          ok = false;
          break;
        }
        if (pattern.startsWith(":")) {
          values.push(given);
          continue;
        }
        if (given === pattern) continue;
        if (given.includes(hole)) {
          const re = new RegExp(
            `^${given
              .split(hole)
              .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
              .join(".*")}$`,
            "u"
          );
          if (re.test(pattern)) continue;
        }
        ok = false;
        break;
      }
      const last = want.at(-1) ?? "";
      if (
        ok &&
        !(last.startsWith(":") && last.endsWith("*")) &&
        segments.length !== want.length
      ) {
        ok = false;
      }
      if (ok) matched.push({ route, values });
    }
    return matched;
  };
}

/** The path a literal names, after an origin or a leading hole, without its query. */
function pathOf(text: string): { path: string; url: boolean } | undefined {
  let rest = text;
  let url = false;
  const origin = /^(?:https?|wss?):\/\/[^/]*/u.exec(rest);
  if (origin !== null) {
    rest = rest.slice(origin[0].length);
    url = true;
  } else {
    while (rest.startsWith(hole)) {
      rest = rest.slice(1);
      url = true;
    }
  }
  if (!rest.startsWith("/") || rest.startsWith("//")) return undefined;
  rest = rest.split(/[?#\s]/u)[0] ?? "";
  if (rest === "/" && !url) return undefined;
  if (
    rest.length > 1 &&
    !rest.split("/").some((part) => part !== "" && !part.includes(hole))
  ) {
    return undefined;
  }
  return { path: rest, url };
}

function readFile(
  root: string,
  file: string,
  universe: Universe,
  match: ReturnType<typeof routeMatcher>
): FileRead {
  const source = parse(root, file);
  const read: FileRead = {
    imports: [],
    spawns: [],
    unresolved: [],
    surfaces: new Map(),
    notes: [],
    live: false,
    scripted: false,
  };
  const literals = new Set<string>();
  const specifiers = new Set<ts.Node>();
  walk(source, (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      literals.add(node.text);
    }
  });
  const note = (surface: string, node: ts.Node, text: string) => {
    if (read.surfaces.has(surface)) return;
    read.surfaces.set(surface, {
      surface,
      file,
      line: lineOf(source, node),
      text: text.replaceAll(hole, "${}").slice(0, 100),
    });
    // A tool also stands where the selector places a change to it: its file, or its subagent.
    if (surface.startsWith("tool:")) {
      for (const home of universe.toolHomes.get(
        surface.slice("tool:".length)
      ) ?? []) {
        note(home, node, text);
      }
    }
  };
  const isTool = (name: string) =>
    universe.tools.has(name) ||
    universe.toolPrefixes.some(
      (prefix) => name.startsWith(prefix) && name.length > prefix.length
    );

  const addImport = (spec: string, names: string[], node: ts.Node) => {
    const target = resolveFile(root, file, spec);
    if (target === undefined) return;
    specifiers.add(node);
    if (target.endsWith("scripts/lib/live-budget.ts")) read.live = true;
    if (target.endsWith("tests/helpers/fake-openai.ts")) read.scripted = true;
    read.imports.push({ file: target, names });
  };
  for (const statement of source.statements) {
    if (
      (ts.isImportDeclaration(statement) ||
        ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      const names: string[] = [];
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause;
        if (clause?.name !== undefined) names.push("default");
        const bindings = clause?.namedBindings;
        if (bindings !== undefined && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) {
            names.push((element.propertyName ?? element.name).text);
          }
        } else if (bindings !== undefined) names.push("*");
      } else if (
        statement.exportClause !== undefined &&
        ts.isNamedExports(statement.exportClause)
      ) {
        for (const element of statement.exportClause.elements) {
          names.push((element.propertyName ?? element.name).text);
        }
      } else names.push("*");
      addImport(
        statement.moduleSpecifier.text,
        names,
        statement.moduleSpecifier
      );
    }
  }
  walk(source, (node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      addImport(node.arguments[0].text, ["*"], node.arguments[0]);
    }
    if (
      ts.isFunctionDeclaration(node) &&
      node.name?.text === "toolStreamEvents"
    ) {
      read.scripted = true;
    }
  });

  const tools = [...universe.tools];
  // The routes the file's paths name, and what was read from them alone, for the route-table rule.
  const routesNamed = new Set<string>();
  const byPath = new Set<string>();
  walk(source, (node) => {
    if (specifiers.has(node)) return;
    // A scripted model's step names its tool by a pattern (`call: /^web_fetch$/u`): the tools it
    // can take. Only a pattern shaped like a tool's name counts: anchored, or holding a `_` or `-`,
    // with no space, word boundary or ignored case, so a pattern for words (`/low|min/iu`) never
    // does; and it must take at least one tool and at most twelve.
    if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      const written = node.getText(source);
      const body = written.slice(1, written.lastIndexOf("/"));
      const flags = written.slice(written.lastIndexOf("/") + 1);
      const namesATool =
        !flags.includes("i") &&
        !/\\[sbw]|\s/u.test(body) &&
        (body.startsWith("^") || /[_-]/u.test(body));
      if (namesATool && (body.match(/[A-Za-z]/gu) ?? []).length >= 3) {
        let pattern: RegExp | undefined;
        try {
          pattern = new RegExp(body, flags.replace(/[gy]/gu, ""));
        } catch {
          pattern = undefined;
        }
        const taken =
          pattern === undefined
            ? []
            : tools.filter((tool) => pattern.test(tool));
        if (taken.length >= 1 && taken.length <= 12) {
          for (const tool of taken) note(`tool:${tool}`, node, written);
        }
      }
      return;
    }
    if (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node)) {
      const name = propertyName(node.name);
      if (name !== undefined && /[-_]/u.test(name) && isTool(name)) {
        note(`tool:${name}`, node, name);
      }
    }
    if (ts.isArrayLiteralExpression(node)) {
      const items = node.elements.map((element) =>
        ts.isStringLiteral(element) ||
        ts.isNoSubstitutionTemplateLiteral(element)
          ? element.text
          : undefined
      );
      items.forEach((item, at) => {
        const next = items[at + 1];
        if (
          (item === "ctl" || item?.endsWith("scripts/ctl.ts") === true) &&
          next !== undefined &&
          universe.ctl.has(next)
        ) {
          note(`ctl:${next}`, node, `${item} ${next}`);
        }
      });
    }
    const text = literalText(node, hole);
    if (text === undefined) return;
    // A literal that is a tool's name, where the name is no plain word (`schedules-create`).
    if (/[-_]/u.test(text) && isTool(text)) note(`tool:${text}`, node, text);
    for (const named of text.matchAll(/"name"\s*:\s*"([A-Za-z0-9_-]+)"/gu)) {
      const name = named[1] ?? "";
      if (isTool(name)) note(`tool:${name}`, node, text);
    }
    for (const line of text.matchAll(/\bpnpm (?:-s )?ctl ([a-z-]+)/gu)) {
      const command = line[1] ?? "";
      if (universe.ctl.has(command)) note(`ctl:${command}`, node, text);
    }
    if (
      /(^|\/)(compose(\.dev)?\.yaml|Dockerfile)$/u.test(text) ||
      /^deploy\/\S/u.test(text)
    ) {
      note("deploy", node, text);
    }
    const scheduleKey = /^eve\.schedule\.([A-Za-z0-9+/=]+)$/u.exec(text)?.[1];
    if (scheduleKey !== undefined) {
      const named = /schedules\/([a-z-]+)\.ts/u.exec(
        Buffer.from(scheduleKey, "base64").toString()
      );
      if (named?.[1] !== undefined && universe.schedules.has(named[1])) {
        note(`schedule:${named[1]}`, node, text);
      }
    }
    const scheduleFile = /(?:^|\/)agent\/schedules\/([a-z-]+)\.ts$/u.exec(
      text
    )?.[1];
    if (scheduleFile !== undefined && universe.schedules.has(scheduleFile)) {
      note(`schedule:${scheduleFile}`, node, text);
    }
    if (
      isCode(text.replaceAll(hole, "x")) &&
      (/^(scripts|tests|evals)\//u.test(text) || /^\.\.?\//u.test(text))
    ) {
      const files = spawnedFiles(root, file, text, literals);
      if (files === undefined) {
        if (/^(scripts|tests|evals)\//u.test(text))
          read.unresolved.push(text.replaceAll(hole, "${}"));
      } else {
        for (const spawned of files) read.spawns.push(spawned);
      }
    }
    const path = pathOf(text);
    if (path === undefined) return;
    for (const { route, values } of match(path.path)) {
      // A bare origin is no route's evidence: every fake site a lane starts answers there too.
      if (route.pattern === "/") continue;
      routesNamed.add(route.pattern);
      const reached = [route.reach];
      if (route.cases !== undefined) {
        const value = values.at(-1) ?? "";
        const labels = value.includes(hole)
          ? [...route.cases.reach.keys()].filter((label) => literals.has(label))
          : [value];
        for (const label of labels) reached.push(route.cases.reach.get(label));
      }
      const ids = [...route.ids];
      for (const reach of reached) {
        for (const id of reach?.schedules ?? []) ids.push(`schedule:${id}`);
        for (const id of reach?.jobs ?? []) ids.push(`job:${id}`);
      }
      for (const id of ids) {
        if (!read.surfaces.has(id)) byPath.add(id);
        note(id, node, text);
      }
    }
  });
  if (routesNamed.size >= routeTableAt) {
    for (const surface of byPath) read.surfaces.delete(surface);
    read.notes.push(
      `${file}: a route table (${String(routesNamed.size)} routes named), so no route it names is read as exercised`
    );
  }
  return read;
}

/** Every lane's static read, its surfaces sorted, `unknown:` ones last. */
export function readLanes(root: string, universe: Universe): LaneRead[] {
  const match = routeMatcher(universe.routes);
  const reads = new Map<string, FileRead>();
  const fileRead = (file: string) => {
    let read = reads.get(file);
    if (read === undefined) {
      read = readFile(root, file, universe, match);
      reads.set(file, read);
    }
    return read;
  };
  return lanesOf(root).map(({ lane, script }) => {
    const seen = new Set<string>();
    const queue = [script];
    const product = new Map<string, Set<string>>();
    const surfaces = new Map<string, Evidence>();
    const unknown = new Set<string>();
    let live = false;
    let scripted = false;
    while (queue.length > 0) {
      const file = queue.shift() ?? "";
      if (seen.has(file)) continue;
      seen.add(file);
      const read = fileRead(file);
      // Whether a real model answers is the lane's own choice, made in its script: a lane that
      // starts a live budget and imports no scripted model there (helpers it shares do not count).
      if (file === script) {
        live = read.live;
        scripted = read.scripted;
      }
      for (const [surface, evidence] of read.surfaces) {
        if (!surfaces.has(surface)) surfaces.set(surface, evidence);
      }
      for (const text of read.unresolved) unknown.add(`unknown:spawns ${text}`);
      for (const next of [...read.imports.map((i) => i.file), ...read.spawns]) {
        if (isHarness(next) && isCode(next)) queue.push(next);
      }
      for (const { file: target, names } of read.imports) {
        if (!isProduct(target)) continue;
        const known = product.get(target) ?? new Set<string>();
        for (const name of names) known.add(name);
        product.set(target, known);
      }
    }
    if (lane === "deploy")
      surfaces.set(
        "deploy",
        surfaces.get("deploy") ?? {
          surface: "deploy",
          file: script,
          line: 1,
          text: "the deployment lane",
        }
      );
    if (live && !scripted) unknown.add("unknown:live-model");
    // A harness that builds the composition itself drives product code in its own process, where
    // no route, tool or channel names what it reaches.
    if (product.has("compose/stack.ts"))
      unknown.add("unknown:in-process-composition");
    // Never an empty entry by accident: a lane whose read names nothing is picked by default.
    if (surfaces.size === 0 && unknown.size === 0)
      unknown.add("unknown:no-surface-read");
    const list = [...surfaces.keys()].toSorted();
    return {
      lane,
      surfaces: [...list, ...[...unknown].toSorted()],
      evidence: [...surfaces.values()].toSorted((a, b) =>
        a.surface.localeCompare(b.surface)
      ),
      files: [...seen].toSorted(),
      productImports: [...product]
        .map(([file, names]) => ({ file, names: [...names].toSorted() }))
        .toSorted((a, b) => a.file.localeCompare(b.file)),
    };
  });
}
