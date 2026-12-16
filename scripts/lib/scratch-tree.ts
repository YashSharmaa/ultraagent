/**
 * A copy of this tree to build and run in, so a harness never touches a build someone else is
 * running here (`.output` and `.next` are shared by every builder in a worktree). The copy shares
 * `node_modules` by a link, leaves out every `.env` file, and gets its own migration for whatever
 * the schema holds that no migration does yet, as the integrator's will.
 */
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";

type Environment = NodeJS.ProcessEnv;

function run(
  tree: string,
  command: string,
  args: readonly string[],
  environment: Environment
) {
  const result = spawnSync(join(tree, "node_modules", ".bin", command), args, {
    cwd: tree,
    encoding: "utf8",
    env: environment,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed:\n${`${result.stdout}\n${result.stderr}`.slice(-3000)}`
    );
  }
  return result.stdout;
}

/**
 * Copy the tree at `root` into `scratch/tree`, with the bundler told its root moved, and the
 * packages of `modulesFrom` (this checkout's own, by default) linked in.
 */
export function prepareTree(root: string, scratch: string, modulesFrom = root) {
  const tree = join(scratch, "tree");
  const left = new Set([
    ".git",
    ".next",
    ".output",
    ".eve",
    ".turbo",
    "node_modules",
  ]);
  cpSync(root, tree, {
    recursive: true,
    filter: (source) => {
      const name = relative(root, source).split("/")[0] ?? "";
      return (
        !left.has(name) &&
        !(name.startsWith(".env") && !name.endsWith(".example"))
      );
    },
  });
  symlinkSync(join(modulesFrom, "node_modules"), join(tree, "node_modules"));
  // The bundler refuses a link out of its root, and this copy's node_modules is one. Type errors
  // are `tsc`'s to find, and other work in this tree should not stop this run.
  const configPath = join(tree, "next.config.ts");
  writeFileSync(
    configPath,
    scratchNextConfig(readFileSync(configPath, "utf8"), {
      ignoreTypeErrors: true,
      moved: "next.config.ts has moved.",
    })
  );
  return tree;
}

/** Where every copy finds the web app's own config object: its opening, whatever it sets. */
const nextConfigAnchor = "const nextConfig: NextConfig = {";

/**
 * The web app's config for a copy of the tree: the bundler told its root moved (`turbopack.root`,
 * `outputFileTracingRoot`), and type errors left to `tsc` where the lane says so, added to whatever
 * the real config object sets, so the copy builds what ships (RAP9's `images.unoptimized` stays).
 * Throws the lane's own `moved` words when the object's opening is not there exactly once, or when
 * the real config already sets a key the copy sets, which a later key would silently override.
 */
export function scratchNextConfig(
  config: string,
  options: { readonly ignoreTypeErrors: boolean; readonly moved: string }
) {
  const at = config.indexOf(nextConfigAnchor);
  if (at === -1 || config.includes(nextConfigAnchor, at + 1)) {
    throw new Error(options.moved);
  }
  const open = at + nextConfigAnchor.length - 1;
  let depth = 0;
  let close = -1;
  for (let index = open; index < config.length; index += 1) {
    if (config[index] === "{") depth += 1;
    if (config[index] === "}") depth -= 1;
    if (depth === 0) {
      close = index;
      break;
    }
  }
  if (close === -1) throw new Error(options.moved);
  const own = config.slice(open + 1, close).trim();
  const ours: readonly { readonly key: string; readonly value: string }[] = [
    { key: "turbopack", value: '{ root: "/" }' },
    { key: "outputFileTracingRoot", value: '"/"' },
    ...(options.ignoreTypeErrors
      ? [{ key: "typescript", value: "{ ignoreBuildErrors: true }" }]
      : []),
  ];
  if (ours.some(({ key }) => new RegExp(`\\b${key}\\s*:`, "u").test(own))) {
    throw new Error(options.moved);
  }
  const set = ours.map(({ key, value }) => `${key}: ${value}`).join(", ");
  const body = own === "" ? set : `${set}, ${own.replace(/,\s*$/u, "")}`;
  return `${config.slice(0, open)}{ ${body} }${config.slice(close + 1)}`;
}

/**
 * A migration for whatever the schema holds and no migration does yet, in the copy only, so the
 * run's database has every table the code in it reads. Says whether one was made.
 */
export function migrationForTheTree(tree: string, environment: Environment) {
  const before = readdirSync(join(tree, "db", "migrations")).length;
  run(
    tree,
    "drizzle-kit",
    ["generate", "--config", "db/drizzle.config.ts", "--name", "harness_only"],
    environment
  );
  return readdirSync(join(tree, "db", "migrations")).length > before;
}

/** Apply every migration, then the workflow world's tables. */
export function migrate(tree: string, environment: Environment) {
  run(
    tree,
    "drizzle-kit",
    ["migrate", "--config", "db/drizzle.config.ts"],
    environment
  );
  run(tree, "bootstrap", [], environment);
}

/**
 * Node's heap for `eve build` and `next build`, as the Dockerfile gives them. Node's own default is
 * a quarter of the machine's memory: 2 GB on GitHub's 8 GB runner and on the self-hosted runner's
 * job machines, where `eve build` ran out of it in every real-stack job (decision RN10). A Mac with
 * 16 GB or more already gets 4 GB, so nothing changes there.
 */
// Round two's type check holds more than 4 GB of heap (decision R2X11). The business apps' tree
// (v0.29.2) took `eve build` past 6 GB: it aborted out of memory there, and built at 8 GB (BZ1).
// `eve build` keeps every authored module it reads as a whole copy of the app (each bundled alone,
// then imported), so its heap grows with the tree: the registry release beside v0.33.20 held
// 8,499 MB live at its peak (227 copies, then the server's bundle) and aborted at 8,192 (PRG315).
export const buildHeap = {
  NODE_OPTIONS: "--max-old-space-size=10240",
} as const;

/** `eve build`, made the way `pnpm dev:telegram` makes it. */
export function buildAgent(tree: string, environment: Environment) {
  run(tree, "eve", ["build"], { ...environment, ...buildHeap });
  if (!existsSync(join(tree, ".output", "server", "index.mjs"))) {
    throw new Error("eve build made no server.");
  }
}
