/**
 * Every check, as data, for `pnpm ci:local` to run on a developer's machine.
 *
 * Every step stands alone: one failing never stops another, so a run shows every failure at once.
 */

/** The static part of the checks. Each is a turbo task, run one after another. */
export const staticTasks = [
  "lint:app",
  "types:check:app",
  "format:check",
  "knip",
  "check:vendor-strings",
  "check:brand",
  "check:licences",
  "ctl:doctor",
] as const;

/**
 * How many shards the tests are split into, and how many files each runs at once: one per core of
 * a hosted runner with 2 (decision EV21).
 */
export const testShards = 6;
export const testWorkers = 2;

/** One step each, as `pnpm test:e2e-<name>`. */
export const realStackScripts = [
  "gate",
  "ladder",
  "market",
  "rights",
  "ops",
  "deploy",
] as const;

export interface CiStep {
  readonly id: string;
  /** The kind of check this is. */
  readonly job: "in-image" | "real-stack" | "image";
  /** What to run in the copy, as argv. */
  readonly argv: readonly string[];
  /**
   * Steps that must finish first on one machine: two scripts may build into the same `.output`, or listen on the same port.
   */
  readonly after: readonly string[];
  /** What a step needs that a machine may lack. Without it the step is reported as not run, never as passed. */
  readonly needs?: "docker";
}

/**
 * `gate` and `market` both build into the tree's own `.output`, and `market` and `ops` both listen
 * on 4386. Every other real-stack script builds in a copy of its own on its own ports.
 */
const sharesWith: Partial<
  Record<(typeof realStackScripts)[number], readonly string[]>
> = {
  market: ["gate", "ops"],
};

export function ciPlan(input: { readonly shards: number }): readonly CiStep[] {
  const shardCount = Math.max(1, Math.floor(input.shards));
  return [
    ...staticTasks.map((task): CiStep => ({
      id: task,
      job: "in-image",
      argv: ["pnpm", "exec", "turbo", "run", task, "--output-logs=errors-only"],
      after: [],
    })),
    {
      id: "test:runtime",
      job: "in-image",
      argv: ["pnpm", "test:runtime"],
      after: [],
    },
    {
      id: "check:controls",
      job: "in-image",
      argv: ["pnpm", "check:controls"],
      after: [],
    },
    ...Array.from({ length: shardCount }, (_, index): CiStep => ({
      id:
        shardCount === 1
          ? "tests"
          : `tests ${String(index + 1)}/${String(shardCount)}`,
      job: "in-image",
      // Through the machine-wide gate lock, as `pnpm test:app` is: a whole run here never runs
      // beside another gate's on this machine (S5, decisions B2T1 and B2V15).
      argv: [
        "node",
        "--experimental-strip-types",
        "scripts/gate-lock.ts",
        "gate",
        "--",
        "pnpm",
        "exec",
        "vitest",
        "run",
        ...(shardCount === 1
          ? []
          : [
              `--shard=${String(index + 1)}/${String(shardCount)}`,
              `--maxWorkers=${String(testWorkers)}`,
            ]),
      ],
      // The shards share this machine's cores, so they run one after another.
      after:
        index === 0 ? [] : [`tests ${String(index)}/${String(shardCount)}`],
    })),
    ...realStackScripts.map((script): CiStep => ({
      id: `e2e-${script}`,
      job: "real-stack",
      argv: ["pnpm", `test:e2e-${script}`],
      after: (sharesWith[script] ?? []).map((other) => `e2e-${other}`),
    })),
    {
      id: "image",
      job: "image",
      argv: ["docker", "compose", "build"],
      after: [],
      needs: "docker",
    },
  ];
}

/** The steps that may start now: at most `jobs` running at once, each once all it waits for end. */
export function readyToStart(
  plan: readonly CiStep[],
  state: {
    readonly done: ReadonlySet<string>;
    readonly running: ReadonlySet<string>;
    readonly jobs: number;
  }
): readonly CiStep[] {
  const free = state.jobs - state.running.size;
  if (free <= 0) return [];
  return plan
    .filter(
      (step) =>
        !state.done.has(step.id) &&
        !state.running.has(step.id) &&
        step.after.every((id) => state.done.has(id))
    )
    .slice(0, free);
}
