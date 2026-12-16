import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/** Never source, wherever they sit. */
const skippedEverywhere: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
]);

/** Build output, at the top of the repository only. A `dist` folder inside a layer is its code. */
const skippedAtTop: ReadonlySet<string> = new Set([
  ".eve",
  ".next",
  ".nitro",
  ".output",
  ".turbo",
  ".vercel",
  ".wxt",
  "dist",
]);

/** Build output elsewhere, by its path: the landing page's built files carry the name as text (FCW11). */
const builtOutput: ReadonlySet<string> = new Set(["site/dist"]);

const binaryExtensions: ReadonlySet<string> = new Set([
  ".gif",
  ".ico",
  ".jpeg",
  ".jpg",
  ".pdf",
  ".png",
  ".ttf",
  ".webp",
  ".woff",
  ".woff2",
]);

/** A real env file holds secrets, and a finding prints the line it matched. */
function isSecretFile(relativePath: string) {
  const name = path.basename(relativePath);
  return name.startsWith(".env") && name !== ".env.example";
}

/** Every text file under a path, as paths relative to the root with forward slashes. */
export function textFilesUnder(root: string, relativePath: string): string[] {
  if (isSecretFile(relativePath)) return [];
  if (builtOutput.has(relativePath.split(path.sep).join("/"))) return [];
  const absolute = path.join(root, relativePath);
  let stat;
  try {
    stat = statSync(absolute);
  } catch {
    return [];
  }
  if (stat.isFile()) {
    return binaryExtensions.has(path.extname(relativePath))
      ? []
      : [relativePath.split(path.sep).join("/")];
  }
  const atTop = relativePath === "." || relativePath === "";
  return readdirSync(absolute).flatMap((entry) =>
    skippedEverywhere.has(entry) || (atTop && skippedAtTop.has(entry))
      ? []
      : textFilesUnder(root, path.join(relativePath, entry))
  );
}

export function readSource(root: string, relativePath: string) {
  return readFileSync(path.join(root, relativePath), "utf8");
}
