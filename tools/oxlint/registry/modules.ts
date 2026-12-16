import path from "node:path";

import ts from "typescript";
import { z } from "zod";

import type { ESTree } from "@oxlint/plugins";

import {
  canonicalPath,
  resolveRepositoryImport,
} from "../architecture/layers.ts";
import { isStringLiteral } from "../shared/literals.ts";

/** What the registry's lint reads of a tsconfig: its compiler options, and whether it extends one. */
const tsconfigSchema = z.object({
  extends: z.unknown().optional(),
  compilerOptions: z.record(z.string(), z.unknown()).optional(),
});

/**
 * How the repository resolves a module: its tsconfig's options and a cache, read once per root,
 * and each specifier's modules by the folder it is written in, which is all a resolution reads of
 * the importing file (a path from it, the compiler's lookup from its folder).
 */
interface Resolution {
  options: ts.CompilerOptions;
  cache: ts.ModuleResolutionCache;
  root: string;
  named: Map<string, ReadonlySet<string>>;
}

const resolutions = new Map<string, Resolution>();

/**
 * The repository's own resolution settings, from the `tsconfig.json` at its root, comments and all.
 * Unreadable, or extending another file this does not read, it throws, so the lint fails rather
 * than read an alias as no module (fail closed). With no tsconfig, as in a rule's own tests, the
 * bundler's defaults stand and the `@<layer>/*` aliases are read from the layer law.
 */
function resolutionAt(root: string) {
  const known = resolutions.get(root);
  if (known !== undefined) return known;
  const file = path.join(root, "tsconfig.json");
  let options: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    resolveJsonModule: true,
  };
  if (ts.sys.fileExists(file)) {
    const read = ts.readConfigFile(file, (name) => ts.sys.readFile(name));
    if (read.error !== undefined) {
      throw new Error(
        `local-registry cannot read ${file}: ${ts.flattenDiagnosticMessageText(read.error.messageText, "\n")}`
      );
    }
    const config = tsconfigSchema.parse(read.config);
    if (config.extends !== undefined) {
      throw new Error(
        `local-registry reads ${file} alone, and it extends another: teach tools/oxlint/registry/modules.ts to follow it.`
      );
    }
    options = ts.convertCompilerOptionsFromJson(
      config.compilerOptions ?? {},
      root,
      file
    ).options;
    // A `paths` entry is relative to the tsconfig's folder, as the compiler reads it.
    options.pathsBasePath = root;
  }
  const resolution: Resolution = {
    options,
    cache: ts.createModuleResolutionCache(root, (name) => name, options),
    root,
    named: new Map(),
  };
  resolutions.set(root, resolution);
  return resolution;
}

/** Each file a tsconfig `paths` entry can send a specifier to: every match and every target. */
function aliasTargets(source: string, resolution: Resolution) {
  const targets: string[] = [];
  const paths = resolution.options.paths ?? {};
  for (const [pattern, given] of Object.entries(paths)) {
    const star = pattern.indexOf("*");
    let matched: string | undefined;
    if (star === -1) {
      if (source === pattern) matched = "";
    } else {
      const prefix = pattern.slice(0, star);
      const suffix = pattern.slice(star + 1);
      if (
        source.length >= prefix.length + suffix.length &&
        source.startsWith(prefix) &&
        source.endsWith(suffix)
      ) {
        matched = source.slice(prefix.length, source.length - suffix.length);
      }
    }
    if (matched === undefined) continue;
    for (const target of given) {
      targets.push(path.resolve(resolution.root, target.replace("*", matched)));
    }
  }
  return targets;
}

/**
 * A file as the registry's lint compares it: from the repository's real root, symlinks followed,
 * with forward slashes, in lower case (a case-insensitive disk opens `Registered-Text` as
 * `registered-text`), and without its extension or a trailing `/index`. Undefined outside it.
 */
function moduleKey(file: string, root: string) {
  const relative = path.relative(canonicalPath(root), canonicalPath(file));
  if (
    relative === "" ||
    relative.startsWith("..") ||
    path.isAbsolute(relative)
  ) {
    return undefined;
  }
  return relative
    .split(path.sep)
    .join("/")
    .toLowerCase()
    .replace(/\.(?:d\.)?[cm]?[jt]sx?$/u, "")
    .replace(/\/index$/u, "");
}

/**
 * Every repository module an import's specifier can name, however it is spelled (b1-mint): a
 * relative path from the importing file, an absolute path or a file URL, each `paths` alias of the
 * tsconfig and each `@<layer>/*` of the layer law, through any `.` or `..`, and whatever the
 * compiler itself resolves it to (a package's `imports`, a directory's index). A query or a
 * fragment a bundler would drop is dropped first. Each comes back as `moduleKey` gives it, so
 * `core/ports/registered-text` stands for every way of writing that file.
 */
export function modulesNamed(
  importer: string,
  written: string,
  repositoryRoot: string
): ReadonlySet<string> {
  const root = path.resolve(repositoryRoot);
  const resolution = resolutionAt(root);
  const asked = `${path.dirname(path.resolve(importer))}\0${written}`;
  const known = resolution.named.get(asked);
  if (known !== undefined) return known;
  const source = written.replace(/(?!^)[?#].*$/su, "");
  const files: string[] = [...aliasTargets(source, resolution)];
  const given = resolveRepositoryImport(importer, source, root);
  if (given !== undefined) files.push(given);
  const resolved = ts.resolveModuleName(
    source,
    importer,
    resolution.options,
    ts.sys,
    resolution.cache
  ).resolvedModule;
  if (resolved !== undefined) files.push(resolved.resolvedFileName);
  const keys = new Set<string>();
  for (const file of files) {
    const key = moduleKey(file, root);
    if (key !== undefined) keys.add(key);
  }
  resolution.named.set(asked, keys);
  return keys;
}

/**
 * The module an `import()` names, where it is written as one string: a literal, or a template with
 * nothing put in it. Undefined where the specifier is worked out as the code runs, which no rule
 * can resolve, so a rule that holds a module to its owners refuses it (fail closed, PRG168).
 */
export function writtenModule(source: ESTree.Expression): string | undefined {
  if (isStringLiteral(source)) return source.value;
  if (source.type === "TemplateLiteral" && source.expressions.length === 0) {
    return source.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}
