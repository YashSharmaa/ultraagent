/**
 * The one place outside `env.ts` and `env/control-plane.ts` that reaches `process.env` (round
 * 3b, W6; decision WCF2; the founders' one-env rule of 2026-11-14). A script, a harness or a build
 * config that has no validated environment to go through reads and writes it here, so a direct
 * read anywhere else is a stray one, and `tests/source/one-settings-one-env.test.ts` fails on it.
 *
 * - `processEnvironment()` is this process's own environment, live: what a supervisor hands its
 *   children, or a name a script reads once. Writing to it writes the process's environment.
 * - `applyLayeredEnv` sets what the env files give where the shell set nothing (`load-env.ts`).
 *
 * Application code never calls these: it reads `env` from `@shared/environment`, and an adapter
 * gets only the names it declared, through compose.
 */

/** This process's environment, live. */
export function processEnvironment(): NodeJS.ProcessEnv {
  return process.env;
}

/**
 * The names the preload set from the env files in this process, because the shell had not. Kept so
 * the doctor and `pnpm dev:telegram` can tell a value the shell gave from one a file gave, by name
 * (decision GDB2). Names only.
 */
const filledFromFiles = new Set<string>();

/** Each value where the shell set nothing: what the shell set always wins over a file. */
export function applyLayeredEnv(
  values: Readonly<Record<string, string>>,
  target: Record<string, string | undefined> = process.env
) {
  for (const [name, value] of Object.entries(values)) {
    if (target[name] !== undefined) continue;
    target[name] = value;
    if (target === process.env) filledFromFiles.add(name);
  }
}

/** The names the preload set from the files in this process, never their values. */
export function namesFilledFromFiles(): ReadonlySet<string> {
  return filledFromFiles;
}
