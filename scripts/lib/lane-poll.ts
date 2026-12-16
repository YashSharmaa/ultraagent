/**
 * A lane's waits on its own server (SXR3I-98). The lane's front, which carries every vendor call
 * the server makes, runs on the lane's one event loop, so a wait that read the database with
 * `spawnSync` held the guard's answers back for as long as psql took: 10 ms on a quiet Mac, and on
 * a loaded one long enough that answers came in a batch as each read ended, past the check's 4 s
 * (`contentScreenConfig.timeoutMs`), and a read went unscreened (v0.33.20's gate 3b and its rerun).
 * Here a poll's read runs as a process of its own, and the loop forwards meanwhile.
 */
import { execFile } from "node:child_process";

/** Run a command to its end without holding the event loop: its output, or its failure. */
export function runAsked(
  command: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
  cwd?: string
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        cwd,
        encoding: "utf8",
        env: environment,
        maxBuffer: 64 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`${command} failed:\n${stdout}\n${stderr}`));
          return;
        }
        resolve(stdout);
      }
    );
    // Nothing is said to it, as `spawnSync` gave it nothing.
    child.stdin?.end();
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Check, then wait `everyMs`, until `condition` holds; past `timeoutMs`, fail naming `what`. */
export async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 120_000,
  everyMs = 120
) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(everyMs);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}
