/**
 * A lane's waits on its own server leave the event loop free (SXR3I-98). The lane's front forwards
 * the server's vendor calls on that loop, so a poll that held it while psql ran held the guard's
 * answers too: on a loaded Mac they reached the server past the check's 4 s, and a read went
 * unscreened (v0.33.20's gate 3b and its rerun).
 */
import { describe, expect, it } from "vitest";
import { runAsked, until } from "../lane-poll";

const shell: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: "/usr/bin:/bin" };

/** A read as slow as psql on a loaded Mac, then the count it answers. */
const slowRead = () => runAsked("/bin/sh", ["-c", "sleep 0.6; echo 0"], shell);

describe("a lane's poll on its own database", () => {
  it("leaves the event loop free while its read runs, so the front forwards meanwhile", async () => {
    const gaps: number[] = [];
    let last = performance.now();
    const ticker = setInterval(() => {
      const now = performance.now();
      gaps.push(now - last);
      last = now;
    }, 10);
    try {
      await until(
        async () => (await slowRead()).trim() === "0",
        "the read",
        5000
      );
    } finally {
      clearInterval(ticker);
    }
    // To the end of the wait as well: held, the loop stops for the whole 600 ms read, and the poll
    // is over before the ticker could say so; free, it ticks on throughout.
    gaps.push(performance.now() - last);
    expect(Math.max(...gaps)).toBeLessThan(250);
  });

  it("fails as the read did, with what it printed", async () => {
    await expect(
      runAsked("/bin/sh", ["-c", "echo refused >&2; exit 3"], shell)
    ).rejects.toThrow(/refused/u);
  });
});
