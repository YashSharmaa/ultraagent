/**
 * Regenerates the closed list of failure places (`core/telemetry/failure-places.ts`) from the
 * source: every `logFailure` call with a quoted place, and every place a typed caller takes from
 * the list, so `ops.failure` counts each place by name (observability plan 3.2, F9).
 *
 *   node --experimental-strip-types scripts/failure-places.ts           # say what differs
 *   node --experimental-strip-types scripts/failure-places.ts --write   # rewrite the list
 *
 * `tests/telemetry/failure-places.test.ts` reads the source through `failurePlacesInSource`, and
 * fails while the list and the source disagree.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const listFile = "core/telemetry/failure-places.ts";
const roots = ["agent", "compose", "app", "db", "core"];
const listStart = "export const failurePlaces = [\n";

function sources(root: string) {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "tests" || name.startsWith(".")) {
        continue;
      }
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name)) {
        files.push(path);
      }
    }
  };
  for (const folder of roots) walk(join(root, folder));
  return files.filter((path) => relative(root, path) !== listFile);
}

/**
 * What the source names, against what the list holds: every quoted `logFailure` place, every
 * listed place a source still names (a typed caller's), and what that adds and takes away.
 */
export function failurePlacesInSource(root: string) {
  const texts = sources(root).map((path) => readFileSync(path, "utf8"));
  const literal = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(/logFailure\(\s*"([^"]*)"/gu)) {
      if (match[1] !== undefined) literal.add(match[1]);
    }
  }
  const current = readFileSync(join(root, listFile), "utf8");
  const listed = new Set(
    [...current.matchAll(/^ {2}"([^"]+)",$/gmu)].map((match) => match[1] ?? "")
  );
  const everything = texts.join("\n");
  const kept = [...listed].filter((place) => everything.includes(`"${place}"`));
  const places = [...new Set([...literal, ...kept])].toSorted((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  );
  return {
    current,
    literal,
    places,
    added: places.filter((place) => !listed.has(place)),
    removed: [...listed].filter((place) => !places.includes(place)),
  };
}

function main(root: string) {
  const { current, places, added, removed } = failurePlacesInSource(root);
  if (!process.argv.includes("--write")) {
    console.log(`added: ${added.join(", ") || "none"}`);
    console.log(`removed: ${removed.join(", ") || "none"}`);
    process.exitCode = added.length + removed.length > 0 ? 1 : 0;
    return;
  }
  const start = current.indexOf(listStart);
  const end = current.indexOf("] as const;", start);
  if (start === -1 || end === -1) {
    throw new Error("The list's shape has changed.");
  }
  const head = current.slice(0, start + listStart.length);
  const body = places.map((place) => `  "${place}",\n`).join("");
  writeFileSync(join(root, listFile), `${head}${body}${current.slice(end)}`);
  console.log(
    `${String(places.length)} places, ${String(added.length)} added, ${String(removed.length)} removed`
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.cwd());
}
