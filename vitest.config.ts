import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: "server-only",
        replacement: fileURLToPath(
          new URL("tests/helpers/server-only.ts", import.meta.url)
        ),
      },
      {
        find: /^@db$/u,
        replacement: fileURLToPath(new URL("db/index.ts", import.meta.url)),
      },
      {
        find: /^@shared\/environment$/u,
        replacement: fileURLToPath(
          new URL("shared/environment/env.ts", import.meta.url)
        ),
      },
      ...[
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
      ].map((owner) => ({
        find: new RegExp(`^@${owner}/(.*)$`, "u"),
        replacement: fileURLToPath(new URL(`${owner}/$1`, import.meta.url)),
      })),
    ],
  },
  test: {
    setupFiles: ["./tests/setup-env.ts"],
    // Git worktrees kept inside the checkout are each a whole copy of the tests: a run here
    // collects none of them (cold audit 354).
    exclude: [...configDefaults.exclude, ".worktrees/**", "**/.worktrees/**"],
    // Two thirds of the machine's cores, not all but one: many files run real SQL, servers and
    // timers, and `pnpm check` runs the type check, lint and knip beside them. With every core
    // taken, cases with a real-time budget lost it at random, a different few each full run
    // (decision B2Y2).
    maxWorkers: "66%",
    // A file's setup that builds a real database waits on PGlite running every migration, 5 s alone
    // on a loaded laptop and past the default 10 s with four files doing it at once on four cores, as
    // CI's shards run (the Linux run of BG-3, decision EV16). A setup that hangs still fails.
    hookTimeout: 30_000,
  },
});
