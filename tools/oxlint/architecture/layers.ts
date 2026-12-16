import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Top-level repository owners that the layer law knows about. */
export const repositoryLayers = [
  "adapters",
  "agent",
  "app",
  "compose",
  "config",
  "core",
  "db",
  "evals",
  "scripts",
  "shared",
  "tests",
  "tools",
  "web",
] as const;

export type RepositoryLayer = (typeof repositoryLayers)[number];

const aliasPattern = new RegExp(
  `^@(${repositoryLayers.join("|")})(?:/(.*))?$`,
  "u"
);

/** Path of a file relative to the repository root, or undefined when outside it. */
export function repositoryRelativePath(
  filePath: string,
  repositoryRoot: string
) {
  const relativePath = path.relative(repositoryRoot, path.resolve(filePath));
  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    return undefined;
  }
  return relativePath;
}

export function layerForPath(filePath: string, repositoryRoot: string) {
  const normalizedPath = path.resolve(filePath);
  if (normalizedPath === path.join(repositoryRoot, "proxy.ts")) return "web";

  const relativePath = repositoryRelativePath(normalizedPath, repositoryRoot);
  if (relativePath === undefined) return undefined;

  const [root] = relativePath.split(path.sep);
  return repositoryLayers.find((candidate) => candidate === root);
}

/**
 * Where a path really leads, following symlinks. A file need not exist yet, and an
 * import usually leaves off its extension, so this resolves the longest part of the
 * path that does exist.
 */
export function canonicalPath(filePath: string) {
  let existing = filePath;
  let rest = "";
  while (existing !== path.dirname(existing)) {
    try {
      return path.join(realpathSync(existing), rest);
    } catch {
      rest = path.join(path.basename(existing), rest);
      existing = path.dirname(existing);
    }
  }
  return filePath;
}

/**
 * Resolve an import specifier to the repository file it points at, normalising
 * `..` segments so `@shared/../agent/agent` cannot hide its real owner.
 * Returns undefined for a package import.
 */
export function resolveRepositoryImport(
  importer: string,
  source: string,
  repositoryRoot: string
) {
  if (source.startsWith(".")) {
    return path.resolve(path.dirname(importer), source);
  }
  if (path.isAbsolute(source)) return path.resolve(source);
  if (source.startsWith("file:")) {
    try {
      return fileURLToPath(source);
    } catch {
      return path.resolve("/", source);
    }
  }

  const match = aliasPattern.exec(source);
  const aliasRoot = match?.[1];
  if (!aliasRoot) return undefined;
  return path.resolve(repositoryRoot, `${aliasRoot}/${match[2] ?? ""}`);
}

/** Test code is exempt from production-only rules, never from `adapters` rules. */
export function isTestFile(relativePath: string) {
  return (
    /\.test\.[cm]?tsx?$/u.test(relativePath) ||
    relativePath.split(path.sep).some((part) => /^_?tests$/u.test(part))
  );
}
