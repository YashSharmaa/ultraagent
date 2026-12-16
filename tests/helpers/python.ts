/**
 * Whether a suite that runs the code machine's Python can run here: python3 on PATH, and for the
 * images skill uv with the machine's pinned Pillow in its cache. A suite without them skips loudly,
 * and fails under CI, as `tests/helpers/chromium.ts` does for a browser (decision RC7): a guard
 * that skips without a word is no guard at all (cold audit c1 scripts-db-tests-7 and 161). The
 * check image (`Dockerfile`, stage `check`) installs python3, Pillow and uv for them.
 */
import { spawnSync } from "node:child_process";

type Env = Readonly<Record<string, string | undefined>>;

/** Whether `python3 --version` answers, with this environment's PATH. */
function pythonFound(
  // oxlint-disable-next-line eslint/no-restricted-properties -- A test's own setting, and no part of what runs in production.
  env: Env = process.env
) {
  return (
    spawnSync("python3", ["--version"], {
      encoding: "utf8",
      env: { ...env, NODE_ENV: "test" },
    }).status === 0
  );
}

/**
 * True when what a suite needs is here. When it is not, it says so on stderr and returns false,
 * and under CI it throws, so the suite fails rather than skipping.
 */
export function readyForSuite(
  suite: string,
  found: boolean,
  missing: string,
  // oxlint-disable-next-line eslint/no-restricted-properties -- A test's own setting, and no part of what runs in production.
  env: Env = process.env
): boolean {
  if (found) return true;
  const message = `${suite}: ${missing} not found. The check image installs it (Dockerfile, stage check); on a Mac, \`brew install python uv\`.`;
  if (env.CI === "true" || env.CI === "1") throw new Error(message);
  process.stderr.write(`SKIPPED ${message}\n`);
  return false;
}

/** python3 for a suite: present, or a loud skip, or under CI a throw. */
export function pythonForSuite(
  suite: string,
  // oxlint-disable-next-line eslint/no-restricted-properties -- A test's own setting, and no part of what runs in production.
  env: Env = process.env
) {
  return readyForSuite(suite, pythonFound(env), "python3", env);
}
