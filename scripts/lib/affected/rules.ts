/**
 * What a file that is not traced as TypeScript reaches, by explicit rule (aff-select, AFG5 to
 * AFG14). Whatever no rule names is wide: a change the selector cannot place runs the whole
 * system, never an empty plan.
 */
import { z } from "zod";
import { sitePage } from "./surfaces";

export interface Rule {
  /** The kind of file, as the plan reports it. */
  readonly kind: string;
  /** Why it is wide, when it is. */
  readonly wide?: string;
  /** Surfaces it reaches directly. */
  readonly surfaces?: readonly string[];
  /** Lanes it picks directly, with the reason. */
  readonly lanes?: readonly { readonly lane: string; readonly why: string }[];
  /** Test files or folders it picks directly. */
  readonly tests?: readonly string[];
  /** Strings whose holders in TypeScript are traced as changed (a seed id, a data file's name). */
  readonly literals?: readonly string[];
  /** Traced as TypeScript, declaration by declaration. */
  readonly typescript?: boolean;
  /** When no TypeScript holds a literal: wide, or nothing beyond the tests that name the file. */
  readonly unplaced?: "wide" | "tests";
}

const buildSettings = new Set([
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.json",
  "next.config.ts",
  "turbo.json",
  "vitest.config.ts",
  "postcss.config.mjs",
  "Dockerfile",
  ".dockerignore",
  ".node-version",
  ".npmrc",
  "next-env.d.ts",
]);

const checkSettings = new Set([
  "knip.config.ts",
  "oxfmt.config.ts",
  "taze.config.ts",
  ".oxlintrc.jsonc",
  ".gitignore",
  ".semgrepignore",
  ".worktreeinclude",
  ".env.example",
  ".env.production.example",
  "components.json",
]);

const isTypeScript = (path: string) => /\.(?:ts|tsx|mts|cts)$/u.test(path);

const seedHead = z.object({ id: z.string().min(1) });

/** A seed's id, from its front matter. */
export function seedId(text: string | undefined) {
  const match = /^---\n([\s\S]*?)\n---/u.exec(text ?? "");
  if (match === null) {
    return undefined;
  }
  try {
    const head = seedHead.safeParse(JSON.parse(match[1] ?? ""));
    return head.success ? head.data.id : undefined;
  } catch {
    return undefined;
  }
}

const manifest = z
  .object({ scripts: z.record(z.string(), z.string()).default({}) })
  .catchall(z.json());

function readManifest(text: string | undefined) {
  try {
    const parsed = manifest.safeParse(JSON.parse(text ?? "{}"));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The scripts of a package.json that differ, or why the change is more than scripts. */
export function packageChange(
  before: string | undefined,
  after: string | undefined
) {
  const old = readManifest(before);
  const now = readManifest(after);
  if (old === undefined || now === undefined) {
    return { wide: "package.json does not read", scripts: [] };
  }
  const keys = new Set([...Object.keys(old), ...Object.keys(now)]);
  for (const key of keys) {
    if (
      key !== "scripts" &&
      JSON.stringify(old[key]) !== JSON.stringify(now[key])
    ) {
      return { wide: `package.json's "${key}" changed`, scripts: [] };
    }
  }
  const names = new Set([
    ...Object.keys(old.scripts),
    ...Object.keys(now.scripts),
  ]);
  return {
    wide: undefined,
    scripts: [...names].filter(
      (name) => old.scripts[name] !== now.scripts[name]
    ),
  };
}

export function ruleFor(change: {
  readonly path: string;
  readonly before: () => string | undefined;
  readonly after: () => string | undefined;
}): Rule {
  const { path } = change;
  const name = path.split("/").at(-1) ?? path;
  if (buildSettings.has(path)) {
    return { kind: "build setting", wide: `${path} is a build setting` };
  }
  if (/(?:^|\/)compose(?:\.[a-z0-9-]+)?\.ya?ml$/u.test(path)) {
    return { kind: "compose file", wide: `${path} is a compose file` };
  }
  if (path.startsWith("patches/")) {
    return { kind: "dependency patch", wide: `${path} patches a dependency` };
  }
  if (path.startsWith("db/migrations/")) {
    return { kind: "migration", wide: `${path} is a database migration` };
  }
  if (path === "package.json") {
    const scripts = packageChange(change.before(), change.after());
    if (scripts.wide !== undefined) {
      return { kind: "package manifest", wide: scripts.wide };
    }
    return {
      kind: "package scripts",
      lanes: scripts.scripts.flatMap((script) => {
        const lane = /^test:e2e-([a-z0-9-]+)$/u.exec(script)?.[1];
        return lane === undefined
          ? []
          : [{ lane, why: `its script "${script}" changed` }];
      }),
    };
  }
  if (
    checkSettings.has(path) ||
    path.startsWith("tools/oxlint/") ||
    path.startsWith(".github/")
  ) {
    return { kind: "check setting", unplaced: "tests" };
  }
  const lane = /^scripts\/e2e-([a-z0-9-]+)\.ts$/u.exec(path)?.[1];
  if (lane !== undefined) {
    return {
      kind: "lane script",
      lanes: [{ lane, why: `${path} is the lane itself` }],
    };
  }
  if (/\.test\.tsx?$/u.test(path)) {
    return { kind: "test", tests: [path] };
  }
  if (path === "config/prompts/manifest.ts") {
    return { kind: "seed manifest", typescript: true };
  }
  if (/^config\/prompts\/.+\.md$/u.test(path)) {
    const id = seedId(change.after()) ?? seedId(change.before());
    if (id === undefined) {
      return { kind: "registry seed", wide: `${path} has no seed id to place` };
    }
    return {
      kind: "registry seed",
      literals: [`"${id}"`],
      unplaced: "wide",
      tests: ["tests/registry"],
    };
  }
  if (path.startsWith("site/")) {
    return {
      kind: "site",
      surfaces: [sitePage(path)],
      lanes: [
        {
          lane: "render",
          why: `${path} is the site, which the render lane draws`,
        },
      ],
      tests: ["tests/site"],
    };
  }
  if (
    path.startsWith("docs/") ||
    path.startsWith("licenses/") ||
    /^[^/]+\.md$/u.test(path) ||
    path === "LICENSE"
  ) {
    return { kind: "docs", tests: ["tests/docs"], unplaced: "tests" };
  }
  if (path.startsWith("deploy/")) {
    return { kind: "deploy", surfaces: ["deploy"], unplaced: "tests" };
  }
  if (path.startsWith("evals/")) {
    return isTypeScript(path)
      ? { kind: "eval", typescript: true }
      : { kind: "eval data", unplaced: "tests" };
  }
  if (isTypeScript(path)) {
    return { kind: "typescript", typescript: true };
  }
  if (/^(?:tests|[^/]+\/tests)\//u.test(path)) {
    return { kind: "test data", literals: [name], unplaced: "tests" };
  }
  if (path.startsWith("public/")) {
    return {
      kind: "public file",
      surfaces: [`route:/${path.slice("public/".length)}`],
      unplaced: "tests",
    };
  }
  if (/^app\/.+\.css$/u.test(path)) {
    return { kind: "style", surfaces: ["route:*"], unplaced: "tests" };
  }
  const subagent = /^agent\/subagents\/([^/]+)\//u.exec(path)?.[1];
  if (subagent !== undefined) {
    return {
      kind: "subagent file",
      surfaces: [`tool:${subagent}`],
      literals: [name],
      unplaced: "tests",
    };
  }
  if (
    /\.(?:json|txt|ttf|mjs|js|sh|py)$/u.test(path) &&
    /^(?:adapters|config|core|agent|scripts|db)\//u.test(path)
  ) {
    return { kind: "data file", literals: [name], unplaced: "wide" };
  }
  return { kind: "unknown", wide: `${path} is a kind of file no rule places` };
}
